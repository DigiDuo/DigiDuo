/* Shared drawing primitives for the two FM machines. Screen coordinates are
   those of the 128x64 OLED. The canvas owns only x=17..123, y=11..63. */
#include <stdint.h>
#include <dk/page/page.h>
#include <dk/gen/imports.h>

static void background(uint32_t *c, const uint32_t *base)
{
    for (unsigned i = 0; i < 214; i++)
        c[i] = base[i];
}

/* One dictionary lookup per changed column. The bottom copy of a control is
   27 pixels lower, five bits earlier in the second 32-pixel band. */
static void tile(uint32_t *c, unsigned x, unsigned band, unsigned n, const uint32_t *bits,
                 const uint8_t *cols, unsigned index)
{
    for (unsigned i = 0; i < n; i++)
        c[2 * (x - 17 + i) + band] ^= bits[cols[n * index + i]];
}
static inline void lower(uint32_t *c, unsigned x, unsigned band, unsigned n, const uint32_t *bits,
                         const uint8_t *cols, unsigned index)
{
    (void)band;
    for (unsigned i = 0; i < n; i++)
        c[2 * (x - 17 + i)] ^= bits[cols[n * index + i]] >> 5;
}

static void point(uint32_t *c, int x, int y, int on)
{
    if (x < 17 || x > 123 || y < 11 || y > 63)
        return;
    uint32_t *col = c + 2 * (x - 17) + (y < 32);
    uint32_t bit = 1u << (y & 31);
    if (on)
        *col |= bit;
    else
        *col &= ~bit;
}

static void line(uint32_t *c, int x, int y, int x1, int y1)
{
    int dx = x1 - x, dy = y1 > y ? y1 - y : y - y1, dir = y1 > y ? 1 : -1;
    int err = dx - dy;
    for (;;) {
        point(c, x, y, 1);
        if (x == x1 && y == y1)
            return;
        int twice = 2 * err;
        if (twice >= -dy) {
            err -= dy;
            x++;
        }
        if (twice < dx || (twice == dx && dir < 0 && (dx & (dx - 1)) == 0)) {
            err += dx;
            y += dir;
        }
    }
}

static void handle(uint32_t *c, int x, int y)
{
    for (int j = -1; j <= 1; j++)
        for (int i = -1; i <= 1; i++)
            point(c, x + i, y + j, i || j);
}

static int scale(unsigned raw, unsigned span)
{
    return (int)((raw * span + 16256) / 32512);
}

static inline void envelope(uint32_t *c, int dy, int tone, unsigned attack, unsigned decay,
                            unsigned end, unsigned delay, int triggered)
{
    int left = tone ? 46 : 47, right = tone ? 103 : 97;
    // With TRG disabled the Digitone reserves fourteen pixels for
    // the held note between the attack and decay segments.
    int start = left + scale(delay, triggered ? 16 : 11);
    int a = start + scale(attack, triggered ? 19 : 14);
    int hold = a + (triggered ? 0 : 14);
    int d = hold + scale(decay, !tone ? 38 : triggered ? 19 : 14);
    int level = 29 + dy - scale(end, 13);
    for (int x = left + 1; x < right; x++) {
        point(c, x, 13 + dy, 1);
        point(c, x, 29 + dy, 1);
    }
    for (int y = 14 + dy; y < 29 + dy; y++) {
        point(c, left, y, 1);
        point(c, right, y, 1);
        if ((y ^ dy) & 1) {
            if (tone)
                point(c, a, y, 1);
            if (!triggered)
                point(c, hold, y, 1);
            point(c, d, y, 1);
        }
    }
    if (tone)
        line(c, start, 29 + dy, a, 16 + dy);
    if (!triggered) {
        line(c, a, 16 + dy, hold, 16 + dy);
        line(c, a + 7, 19 + dy, a + 7, 25 + dy);
        line(c, a + 8, 20 + dy, a + 9, 21 + dy);
        line(c, a + 6, 24 + dy, a + 6, 26 + dy);
        point(c, a + 5, 25 + dy, 1);
    }
    line(c, hold, 16 + dy, d, level);
    line(c, d, level, right, level);
    handle(c, d, level);
    handle(c, (d + right + 1) / 2, level);
    if (tone) {
        handle(c, a, 16 + dy);
        if (attack == 0)
            point(c, a, 16 + dy, 1);
        else
            point(c, d, level, 0);
    }
    line(c, left, 14 + dy, left, 28 + dy);
    if (level == 29 + dy) {
        if (d != left)
            point(c, d, level, 1);
        point(c, right, level, 0);
        point(c, (d + right + 1) / 2, level, 1);
    }
}

static inline void digit(uint32_t *c, const uint8_t *face, int x, int y, unsigned value)
{
    for (int i = 0; i < 3; i++)
        c[2 * (x - 17 + i) + (y < 32)] |= (uint32_t)face[3 * (value % 10) + i] << (y & 31);
}

static unsigned limit(int v, unsigned high)
{
    return v < 0 ? 0 : (unsigned)v > high ? high : (unsigned)v;
}

/* Temporary value in place of a label. Tone uses a three-column face,
   Drum four. Both use a narrow decimal point. */
static inline void caption(uint32_t *c, const uint8_t *face, int centre, int y, int half, int value,
                           unsigned decimals)
{
    int stride = half == 11 ? 5 : 4;
    for (int i = centre - half; i <= centre + half; i++)
        c[2 * (i - 17)] &= ~(31u << (y - 32));
    /* SIGNED shifts the signed 8.8 word before rendering. */
    if (!decimals && value < 0)
        value = -(((-value + 255) >> 8) << 8);
    unsigned n = value < 0 ? -value : value;
    unsigned whole = n >> 8;
    int places = whole >= 100 ? 3 : whole >= 10 ? 2 : 1;
    int width = (places + decimals) * stride - 1 + (decimals ? 2 : 0) + (value < 0 ? stride : 0);
    int x = centre - width / 2;
    if (value < 0) {
        line(c, x, y + 2, x + stride - 2, y + 2);
        x += stride;
    }
    unsigned frac = (n & 255) * 100 / 256;
    /* The original DEC1/DEC2 formatters show the smallest positive
       step just above zero (finding 186). */
    if (n && n <= 7 && decimals == 1)
        frac = 10;
    else if (n && !frac && n <= 7)
        frac = 1;
    const unsigned parts[] = {whole / 100, whole / 10, whole, frac / 10, frac};
    for (unsigned d = 3 - places; d < 3 + decimals; d++) {
        if (d == 3) {
            point(c, x, y + 4, 1);
            x += 2;
        }
        int start = (parts[d] % 10) * (stride - 1);
        for (int i = 0; i < stride - 1; i++)
            if (x + i >= 17 && x + i <= 123)
                c[2 * (x + i - 17)] |= (uint32_t)face[start + i] << (y - 32);
        x += stride;
    }
}

static void dk_fm_edit(uint32_t *c, unsigned page, const uint16_t *v, unsigned shared,
                       unsigned knob);

/* Only a native turn starts a highlight. Selecting a sound, visiting a page
   or applying a lock may change the displayed values without a turn. */
static unsigned focus(unsigned track, unsigned page, unsigned control)
{
    static unsigned last, active;
    static uint32_t changed;
    unsigned key = 1 + track * 4 + page;
    uint32_t now = dk_time_blocks();
    if (key != last || now - changed >= 1500)
        active = 8;
    if (control >= 1 && control <= 8 && key == last) {
        active = control - 1;
        changed = now;
    }
    last = key;
    return active;
}

/* The SDK supplies a scratch bitmap and the values actually shown, including
   a held step's parameter locks. Never retain the frame after returning. */
static void dk_fm_render(uint32_t *c, unsigned page, const uint16_t *v, unsigned shared);
static void dk_fm_draw(const dk_knob_frame *f, unsigned page)
{
    const dk_page_frame *p = &f->page;
    if (p->size < sizeof(*f) || p->canvas.width != 107 || !f->columns)
        return;
    uint16_t v[16];
    for (unsigned i = 0; i < 8; i++) {
        v[i] = (uint16_t)limit(p->params[i], 32767);
        v[8 + i] = i < 7 ? (uint16_t)limit(p->word_values[1 + i], 0x7f00) : 0;
    }
    p->canvas.fill_rect(0, 0, 106, 52, 0);
    unsigned shared = limit(p->word_values[0], 0x700);
    dk_fm_render(f->columns, page, v, shared);
    unsigned knob = focus(p->track, page, f->control);
    if (knob < 8)
        dk_fm_edit(f->columns, page, v, shared, knob);
}

static void dk_fm_first(const dk_knob_frame *f)
{
    dk_fm_draw(f, 0);
}
static void dk_fm_second(const dk_knob_frame *f)
{
    dk_fm_draw(f, 1);
}
static void dk_fm_third(const dk_knob_frame *f)
{
    dk_fm_draw(f, 2);
}
static void dk_fm_fourth(const dk_knob_frame *f)
{
    dk_fm_draw(f, 3);
}
static void (*const dk_fm_draws[])(const dk_knob_frame *) = {dk_fm_first, dk_fm_second, dk_fm_third,
                                                             dk_fm_fourth};
