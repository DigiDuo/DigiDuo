/* Arpeggiator editor, sharing the NOTE EDIT canvas and encoder filter.
   The DT2 has no ARP key. TRK + KEYBOARD opens the view. */
#include "arp.h"

static dk_ui_view *arp_view;
static unsigned arp_target, arp_cursor;
static arp_config clipboard;
static uint64_t arp_down;

static void arp_center(const dk_canvas *c, int x, int y, const char *s)
{
    c->text(x - c->text_width(s) / 2, y, s);
}

static void arp_len_text(char *b, unsigned n)
{
    if (n == 46) {
        put(b, "1.5")[0] = 0;
        return;
    }
    if (n == 6 || n == 14 || n == 30 || n == 62 || n == 78 || n == 94) {
        put_u(put(b, "1/"), n <= 62 ? 512 / (n + 2) : n == 78 ? 4 : 2, 1)[0] = 0;
        return;
    }
    /* Display lengths in sixteenths, rounded to three significant figures. */
    unsigned units = n <= 62    ? n + 2
                     : n <= 78  ? 64 + (n - 62) * 4
                     : n <= 94  ? 128 + (n - 78) * 8
                     : n <= 110 ? 256 + (n - 94) * 16
                     : n <= 123 ? 512 + (n - 110) * 128
                                : (n - 119) * 512;
    unsigned div = units < 32 ? 1000 : units < 320 ? 100 : units < 3200 ? 10 : 1;
    unsigned value = (units * div + 16) / 32;
    if (units >= 32)
        b = put_u(b, value / div, 1);
    if (div > 1) {
        *b++ = '.';
        b = put_u(b, value % div, div == 1000 ? 3 : div == 100 ? 2 : 1);
    }
    *b = 0;
}

static void arp_draw(void *arg, const dk_canvas *c)
{
    (void)arg;
    const arp_config *a = &vp_arp[arp_target];
    static const char modes[][5] = {"OFF", "TRUE", "UP", "DOWN", "CYCL"};
    static const char speeds[][6] = {"1/1",   "1/2.",  "1/2",   "1/4.",  "1/2T",  "1/4",
                                     "1/4Q",  "1/8.",  "1/4T",  "1/8",   "1/8Q",  "1/16.",
                                     "1/8T",  "1/16",  "1/16Q", "1/32.", "1/16T", "1/32",
                                     "1/32Q", "1/32T", "1/64",  "1/64Q", "1/64T"};
    char b[32];
    c->fill_rect(0, 0, 127, 63, 0);
    put_u(put(b, "ARPEGGIATOR > TRACK "), arp_target + 1, 1)[0] = 0;
    arp_center(c, 64, 1, b);
    c->invert_rect(0, 0, 127, 7);
    arp_center(c, 16, 12, modes[a->mode]);
    arp_center(c, 48, 12, speeds[a->speed]);
    put_u(b, a->range, 1)[0] = 0;
    arp_center(c, 80, 12, b);
    arp_len_text(b, a->nlen);
    arp_center(c, 112, 12, b);
    arp_center(c, 16, 21, "MODE");
    arp_center(c, 48, 21, "SPEED");
    arp_center(c, 80, 21, "RANGE");
    arp_center(c, 112, 21, "N.LEN");
    c->fill_rect(1, 31, 126, 31, 1);
    c->fill_rect(29, 31, 29, 63, 1);
    c->fill_rect(100, 31, 100, 63, 1);
    put_u(put(b, "STEP "), arp_cursor + 1, 2)[0] = 0;
    arp_center(c, 15, 34, b);
    arp_center(c, 15, 40, "OFFSET");
    int offset = a->offsets[arp_cursor];
    put_u(offset < 0 ? put(b, "-") : b, offset < 0 ? -offset : offset, 1)[0] = 0;
    arp_center(c, 15, 50, b);
    arp_center(c, 15, 59, "(E)");
    arp_center(c, 114, 34, "ARP");
    arp_center(c, 114, 40, "LENGTH");
    put_u(b, a->length, 1)[0] = 0;
    arp_center(c, 114, 50, b);
    arp_center(c, 114, 59, "(H)");
    for (int x = 29; x <= 100; x += 71) {
        c->fill_rect(x, 46, x, 46, 0);
        c->fill_rect(x - 1, 48, x + 1, 48, 1);
    }
    int end = 33 + 4 * a->length;
    for (int y = 32; y < 58; y += 2)
        c->fill_rect(end, y, end, y, 1);
    for (unsigned i = 0; i < 16; i++) {
        int x = 33 + 4 * i;
        int y = clamp(43 - a->offsets[i], 33, 54);
        int selected = i == arp_cursor;
        int bottom = 60 + selected;
        if (i >= a->length) {
            c->fill_rect(x + 1, bottom + 1, x + 1, bottom + 1, 1);
            continue;
        }
        if (a->muted & (1u << i))
            c->fill_rect(x, y + 1, x + 2, y + 1, 1);
        else
            c->fill_rect(x - selected, y - selected, x + 2 + selected, y + 2 + selected, 1);
        c->frame_rect(x, bottom, x + 2, bottom + 2, 1);
        if (!(i % 4))
            c->fill_rect(x + 1, bottom + 1, x + 1, bottom + 1, 1);
    }
}

static void arp_turn(void *arg, uint32_t knob, int32_t count)
{
    (void)arg;
    int d = filtered_delta(knob, count);
    if (!d)
        return;
    arp_config *a = &vp_arp[arp_target];
    switch (knob) {
    case 1:
        a->mode = clamp(a->mode + d, 0, ARP_CYCLE);
        if (a->mode)
            a->previous = a->mode;
        break;
    case 2:
        a->speed = clamp(a->speed + d, 0, 22);
        break;
    case 3:
        a->range = clamp(a->range + d, 1, 8);
        break;
    case 4:
        a->nlen = clamp(a->nlen + d, 0, 127);
        break;
    case 5:
        a->offsets[arp_cursor] = clamp(a->offsets[arp_cursor] + d, -64, 63);
        break;
    case 8:
        a->length = clamp(a->length + d, 1, 16);
        break;
    default:
        return;
    }
    arp_save();
}

static int arp_audio(unsigned t)
{
    return t < 16 && BYTE(vp_stock_not_midi((uint8_t *)vp_ed_project() + SEQ_OBJ, t));
}

static int32_t arp_key_input(void *arg, dk_key k, uint32_t flags)
{
    (void)arg;
    uint64_t bit = (uint64_t)1 << (k & 63);
    if (!(flags & DK_UI_KEY_DOWN)) {
        int consumed = (arp_down & bit) != 0;
        arp_down &= ~bit;
        return consumed;
    }
    int func = BYTE(vp_ed_key_down(DK_KEY_FUNC));
    if (!func && (k == DK_KEY_PLAY || k == DK_KEY_STOP))
        return 0;
    arp_down |= bit;
    arp_config *a = &vp_arp[arp_target];
    if (k >= DK_KEY_TRIG1 && k <= DK_KEY_TRIG16) {
        if (arp_audio(k - DK_KEY_TRIG1)) {
            arp_target = k - DK_KEY_TRIG1;
        }
    } else if (k == DK_KEY_NO)
        dk_ui_view_close(arp_view);
    else if (k == DK_KEY_LEFT)
        arp_cursor = arp_cursor ? arp_cursor - 1 : 0;
    else if (k == DK_KEY_RIGHT)
        arp_cursor = arp_cursor < 15 ? arp_cursor + 1 : 15;
    else if (func && k == DK_KEY_RECORD)
        arp_copy(&clipboard, a, sizeof clipboard);
    else {
        if (k == DK_KEY_DOWN)
            a->muted |= 1u << arp_cursor;
        else if (k == DK_KEY_UP)
            a->muted &= ~(1u << arp_cursor);
        else if (func && k == DK_KEY_STOP && clipboard.length)
            arp_copy(a, &clipboard, sizeof clipboard);
        else if (func && k == DK_KEY_PLAY)
            arp_default(a);
        else if (k == DK_KEY_YES || (func && k == DK_KEY_KEYBOARD))
            a->mode = a->mode ? ARP_OFF : a->previous;
        else
            return 1;
        arp_save();
    }
    return 1;
}

static void arp_closed(void *arg)
{
    (void)arg;
    arp_view = 0;
}

void vp_arp_open(unsigned track)
{
    static const dk_ui_view_desc page = {
        .draw = arp_draw, .key = arp_key_input, .closed = arp_closed};
    if (arp_view || g_view)
        return;
    if (track == 16) {
        uint8_t *tr = (uint8_t *)vp_ed_active_track(vp_ed_project());
        if (!tr)
            return;
        track = nl_track(tr);
    }
    if (!arp_audio(track))
        return;
    arp_load();
    arp_cursor = 0;
    arp_target = track;
    arp_down = 0;
    arp_view = dk_ui_view_open(dk_ui_core_handle(), &page);
    if (arp_view)
        dk_ui_view_turns(arp_view, arp_turn, 0);
}
