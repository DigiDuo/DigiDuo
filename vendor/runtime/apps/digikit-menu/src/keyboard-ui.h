#pragma GCC push_options
#pragma GCC optimize("no-jump-tables", "no-tree-loop-distribute-patterns")
#include "../../../platform/voice-pool/src/keyboard.h"

/* Scope bits select track overrides for mode, root and scale respectively.
   Keep a separate pattern default, including the native root and scale. */
typedef struct {
    uint8_t scope;
    kb_setup pattern, tracks[16];
} kb_settings;
static kb_settings keys;
static kb_setup last_keys;
static char kb_id[41];
static unsigned kb_track = 16, kb_dirty;
static int kb_config(const kb_panel *p) { return !p->step && (p->held & 1); }
static int kb_limit(int x, int lo, int hi) { return x < lo ? lo : x > hi ? hi : x; }

static void kb_flush(void)
{
    if (kb_dirty && !dkrt_settings_put((const uint8_t *)kb_id, (const uint8_t *)&keys, sizeof keys))
        kb_dirty = 0;
}

static void kb_load(const kb_panel *p)
{
    kb_setup *s = p->live;
    const kb_setup *t = keys.tracks + p->track;
    *s = keys.scope & 1 ? *t : keys.pattern;
    s->root = keys.scope & 2 ? t->root : p->stock[2];
    s->scale = keys.scope & 4 ? t->scale : (int8_t)p->stock[0];
    if (!(keys.scope & 1))
        s->folded = !!p->stock[1];
    kb_track = p->track;
    last_keys = *s;
}

static void kb_sync(kb_panel *p)
{
    if (!p->stock || !p->key || p->track >= 16)
        return;
    unsigned i = 1;
    while (i < 41 && kb_id[i] == p->key[i])
        i++;
    int changed = i < 41;
    kb_setup *s = p->live;
    if (kb_track < 16) {
        const uint8_t *a = (const uint8_t *)s, *b = (const uint8_t *)&last_keys;
        for (i = 0; i < sizeof *s; i++) {
            if (a[i] == b[i])
                continue;
            unsigned bit = i == offsetof(kb_setup, root)    ? 2
                           : i == offsetof(kb_setup, scale) ? 4
                                                            : 1;
            kb_setup *dst = keys.scope & bit ? keys.tracks + kb_track : &keys.pattern;
            ((uint8_t *)dst)[i] = a[i];
            kb_dirty = 64;
        }
        last_keys = *s;
    }
    if (kb_dirty && (changed || kb_dirty == 1))
        kb_flush();
    else if (kb_dirty)
        kb_dirty--;
    if (changed) {
        kb_id[0] = 'k';
        for (i = 1; i < 41; i++)
            kb_id[i] = p->key[i];
        int n = dk_app_settings_get(kb_id, (uint8_t *)&keys, sizeof keys);
        int valid = n == sizeof keys && keys.scope < 8;
        for (i = 0; valid && i < 17; i++) {
            kb_setup *v = i ? keys.tracks + i - 1 : &keys.pattern;
            valid = v->mode <= CH_MEMORY && v->previous && v->previous <= CH_MEMORY &&
                    v->root < 12 && v->scale >= -1 && v->scale < 35 && v->center < 128 &&
                    v->bass < 4;
        }
        if (!valid) {
            keys.scope = 1;
            kb_setup normal = {
                0, CH_ROOT, 0, 0, 64, p->stock[2], (int8_t)p->stock[0], !!p->stock[1], 0};
            keys.pattern = normal;
            for (i = 0; i < 16; i++)
                keys.tracks[i] = normal;
        }
        kb_dirty = 0;
    }
    if (changed || kb_track != p->track)
        kb_load(p);
    if (!(keys.scope & 2))
        s->root = p->stock[2];
    if (!(keys.scope & 4))
        s->scale = (int8_t)p->stock[0];
}

static void kb_turn(kb_panel *p, unsigned knob, int d)
{
    kb_setup *s = p->live;
    if (kb_config(p)) {
        if (knob < 5 || knob > 7 || !p->stock || p->track >= 16)
            return;
        unsigned bit = 1u << (knob - 5);
        if (!!(keys.scope & bit) == (d > 0))
            return;
        kb_sync(p);
        keys.scope ^= bit;
        kb_load(p);
        kb_dirty = 64;
        return;
    }
    switch (knob) {
    case 4:
        if (s->mode && s->mode != CH_MEMORY)
            s->bass = kb_limit(s->bass - d, 0, 3);
        break;
    case 5: {
        int m = kb_limit((s->mode ? s->mode + 1 : s->folded) + d, 0, 5);
        s->mode = m > 1 ? m - 1 : CH_OFF;
        if (s->mode)
            s->previous = s->mode;
        else
            s->folded = m;
        if (!(keys.scope & 1))
            p->stock[1] = s->folded;
        break;
    }
    case 6:
        if (s->mode == CH_MEMORY) {
            s->transpose = kb_limit(s->transpose + d, -24, 24);
            break;
        }
        s->root = kb_limit(s->root + d, 0, 11);
        if (!(keys.scope & 2))
            p->stock[2] = s->root;
        break;
    case 7:
        if (s->mode == CH_MEMORY)
            break;
        s->scale = kb_limit(s->scale + d, -1, 34);
        if (!(keys.scope & 4))
            p->stock[0] = s->scale;
        break;
    case 8:
        if (s->mode && s->mode != CH_MEMORY)
            s->shape = kb_limit(s->shape + d, 0, p->shape_count - 1);
        break;
    }
}

static void kb_text(const dk_canvas *c, int x, int y, const char *s)
{
    c->text(x - c->text_width(s) / 2, y - 1, s);
}

static void kb_value(const dk_canvas *c, int x, const char *s)
{
    int w = c->text_width_in(DK_FONT_LARGE, s);
    if (w <= 31)
        c->text_in(x - w / 2, 41, DK_FONT_LARGE, s);
    else
        kb_text(c, x, 49, s);
}

#include "../../../platform/voice-pool/src/keyboard-labels.h"
#include "keyboard-values.h"

/* Fixed captions use the display's medium face. Values use live settings. */
static void kb_label(const dk_canvas *c, const uint8_t *data)
{
    int x = data[0], y = data[1], w = data[2], h = data[3];
    data += 4;
    for (int j = 0; j < h; j++) {
        int start = -1;
        for (int i = 0; i <= w; i++) {
            if (i < w && data[i / 8] & (128u >> (i % 8))) {
                if (start < 0)
                    start = i;
            } else if (start >= 0) {
                c->fill_rect(x + start, y + j, x + i - 1, y + j, 1);
                start = -1;
            }
        }
        data += (w + 7) / 8;
    }
}

static void kb_dotted(const dk_canvas *c, int x, int y, int w, int h)
{
    for (int i = 1; i < w; i += 2) {
        c->fill_rect(x + i, y, x + i, y, 1);
        c->fill_rect(x + i, y + h, x + i, y + h, 1);
    }
    for (int i = 1; i < h; i += 2) {
        c->fill_rect(x, y + i, x, y + i, 1);
        c->fill_rect(x + w, y + i, x + w, y + i, 1);
    }
}
#define LABEL(id) kb_label(c, p->labels + KB_##id)

static void kb_piano(const dk_canvas *c, const kb_panel *p, int center)
{
    static const uint8_t pos[] = {3, 7, 11, 15, 19, 27, 31, 35, 39, 43, 47, 51};
    for (int i = 0; i < 8; i++) {
        int x = 33 + 8 * i;
        c->fill_rect(x, 11, x + 5, 29, 1);
        if (i && (kb_black[p->live->root] & (1u << (i - 1))))
            c->fill_rect(x - 4, 11, x + 1, 20, 0);
    }
    for (int i = 0; i < 2; i++) {
        int x = i ? 94 : 33;
        c->fill_rect(x, 11, x, 11, 0);
        c->fill_rect(x, 29, x, 29, 0);
    }
    if (p->live->scale >= 0) {
        for (int i = 0; i < 16; i++) {
            if (!(p->lit & (1u << i)))
                continue;
            int x = (i < 8 ? 31 : 35) + 8 * (i % 8);
            int y = i < 8 ? 17 : 25;
            c->invert_rect(x, y, x + 1, y);
        }
    }
    if (center) {
        int x = 32 + pos[p->live->center % 12];
        for (int i = 0; i < 3; i++)
            c->fill_rect(x - i, 31 + i, x + i + 1, 31 + i, 1);
    }
    for (unsigned i = 0; i < 12; i++)
        if (p->held & (2u << i)) {
            int x = 33 + pos[i];
            c->invert_rect(x - 1, 24, x + 1, 25);
        }
}

static void kb_draw(const kb_panel *p, const dk_canvas *c)
{
    static const char notes[][3] = {"C",  "C#", "D",  "D#", "E",  "F",
                                    "F#", "G",  "G#", "A",  "A#", "B"};
    static const char mode[][7] = {"NORMAL", "ROOT", "CENTER", "SPREAD", "MEMORY"};
    const kb_setup *s = p->live;
    unsigned m = s->mode;
    int config = kb_config(p), memory = m == CH_MEMORY;
    char text[6];
    c->fill_rect(0, 0, 127, 63, 0);
    if (!p->track)
        LABEL(TRACK);
    else {
        text[0] = 'T';
        text[1] = '1' + p->track % 10;
        text[2] = 0;
        if (p->track >= 9) {
            text[1] = '1';
            text[2] = '0' + (p->track + 1) % 10;
            text[3] = 0;
        }
        c->text(2, 1, text);
        c->frame_rect(0, 0, c->text_width(text) + 3, 8, 1);
    }
    LABEL(FUNC);
    if (memory || config) {
        c->fill_rect(31, 6, 31, 6, 0);
        int y = config ? 0 : 8;
        if (config)
            c->fill_rect(0, 0, 127, 8, 0);
        kb_dotted(c, 22, y, 84, 22);
        if (config)
            kb_text(c, 64, 5, "CHORD MEMORY");
        else if (!p->occupied)
            LABEL(EMPTY);
        else
            kb_text(c, 64, 13, "CHORD MEMORY");
        if (config)
            LABEL(CONFIG_HELP);
        else
            LABEL(CREATE);
    } else {
        int center = m == CH_CENTER || m == CH_SPREAD;
        if (center && p->show_position) {
            unsigned pc = s->center % 12, octave = s->center / 12;
            char label[] = "CENTER POS: C#10";
            unsigned j = 12;
            label[j++] = notes[pc][0];
            if (notes[pc][1])
                label[j++] = '#';
            if (octave >= 10)
                label[j++] = '1';
            label[j++] = '0' + octave % 10;
            label[j] = 0;
            kb_text(c, 64, 3, label);
        } else if (center)
            LABEL(POSITION);
        else
            LABEL(OCTAVE);
        kb_piano(c, p, center);
        if (m) {
            LABEL(BASS);
            LABEL(D);
            text[0] = '-';
            text[1] = '0' + s->bass;
            text[2] = 0;
            kb_text(c, 112, 16, text + !s->bass);
        }
    }
    LABEL(MODE);
    LABEL(E);
    if (memory && !config)
        LABEL(TRANS);
    else
        LABEL(ROOT);
    LABEL(F);
    if (!memory || config) {
        LABEL(SCALE);
        LABEL(G);
    } else
        kb_dotted(c, 73, 38, 16, 16);
    if (config || !m || memory)
        kb_dotted(c, 105, 38, 16, 16);
    if (config) {
        c->fill_rect(0, 28, 127, 37, 0);
        c->fill_rect(3, 31, 48, 31, 1);
        c->fill_rect(79, 31, 124, 31, 1);
        LABEL(CONFIG);
        for (int i = 0; i < 3; i++) {
            int x = 16 + 32 * i;
            kb_text(c, x, 46, "PER");
            kb_text(c, x, 52, keys.scope & (1u << i) ? "TRACK" : "PTN");
        }
        return;
    }
    if (m)
        kb_text(c, 16, 46, "CHORD");
    kb_text(c, 16, m ? 52 : 49, !m && s->folded ? "FOLDED" : mode[m]);
    if (memory) {
        int n = s->transpose < 0 ? -s->transpose : s->transpose;
        text[0] = s->transpose < 0 ? '-' : '+';
        text[1] = '0' + n / 10;
        text[2] = '0' + n % 10;
        text[3] = 0;
        if (n < 10) {
            text[1] = text[2];
            text[2] = 0;
        }
        if (n)
            kb_value(c, 48, text);
        else
            LABEL(ZERO);
    } else {
        text[0] = notes[s->root][0];
        text[1] = notes[s->root][1];
        unsigned j = text[1] ? 2 : 1;
        text[j] = '0' + p->octave;
        text[j + 1] = 0;
        if (p->octave == 5)
            kb_label(c, kb_roots[s->root]);
        else
            kb_value(c, 48, text);
        kb_label(c, kb_scales[s->scale + 1]);
        if (m) {
            if (s->scale < 0)
                LABEL(TYPE);
            else
                LABEL(SHAPE);
            LABEL(H);
            kb_text(c, 112, 49, p->shape);
        }
    }
    if (!p->step)
        return;
    if (memory || p->step == CH_STORE) {
        c->fill_rect(97, 0, 127, 35, 0);
        kb_dotted(c, 105, 7, 16, 16);
    }
    c->fill_rect(0, 0, 96, 34, 0);
    LABEL(LEARN);
    c->fill_rect(0, 7, 0, 33, 1);
    c->fill_rect(96, 7, 96, 33, 1);
    c->fill_rect(1, 34, 95, 34, 1);
    LABEL(QUIT);
    if (!p->learned[0])
        LABEL(WAIT);
    else {
        LABEL(PREVIEW);
        LABEL(SAVE);
        LABEL(CLEAR);
        for (int i = 0; i < 21; i++) {
            int x = 7 + 4 * i;
            c->fill_rect(x, 8, x + 2, 16, 1);
            if (i && i % 7 != 3 && i % 7 != 0)
                c->fill_rect(x, 8, x, 12, 0);
            if (i % 7 != 2 && i % 7 != 6 && i != 20)
                c->fill_rect(x + 2, 8, x + 4, 12, 0);
        }
        static const int8_t pitch_x[12] = {0, 2, 4, 6, 8, 12, 14, 16, 18, 20, 22, 24};
        int base = p->learned[1] / 12 - 1;
        c->fill_rect(35, 18, 65, 18, 1);
        for (unsigned i = 1; i <= p->learned[0]; i++) {
            int note = p->learned[i], pos = pitch_x[note % 12];
            int x = 8 + (note / 12 - base) * 28 + pos;
            int y = pos % 4 ? 10 : 14;
            if (x >= 7 && x < 90)
                c->invert_rect(x, y, x, y + 1);
        }
    }
    if (p->step == CH_STORE) {
        c->fill_rect(11, 8, 117, 58, 0);
        c->frame_rect(12, 9, 116, 57, 1);
        LABEL(STORE);
        LABEL(SELECT);
        LABEL(CANCEL);
        LABEL(CONFIRM);
        LABEL(TRIGS);
    }
}
#undef LABEL
static const kb_ui keyboard_ui = {kb_sync, kb_turn, kb_draw};
#pragma GCC pop_options
