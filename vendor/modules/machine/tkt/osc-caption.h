/* The SYN value face is proportional. A one and a minus use three
   columns. Keep the unit suffix in the same centring calculation. */
static void osc_caption(uint32_t *c, unsigned knob, int value, unsigned decimals, int percent)
{
    unsigned n = value < 0 ? -value : value;
    unsigned whole = n >> 8, frac = (n & 255) * 100 / 256;
    const unsigned digits[] = {whole / 100, whole / 10 % 10, whole % 10, frac / 10, frac % 10};
    unsigned first = whole >= 100 ? 0 : whole >= 10 ? 1 : 2;
    int width = -1 + (percent ? 5 : 0) + (value < 0 ? 4 : 0) + (decimals ? 2 : 0);
    for (unsigned i = first; i < 3 + decimals; i++)
        width += digits[i] == 1 ? 4 : 5;
    int centre = 33 + 26 * (knob % 4), y = knob < 4 ? 32 : 59;
    int x = centre - width / 2;
    for (int j = -12; j <= 12; j++)
        c[2 * (centre - 17 + j)] &= ~(31u << (y - 32));
    if (value < 0) {
        line(c, x, y + 2, x + 2, y + 2);
        x += 4;
    }
    for (unsigned i = first; i < 3 + decimals; i++) {
        if (i == 3) {
            point(c, x, y + 4, 1);
            x += 2;
        }
        const uint8_t *glyph = &wide[4 * digits[i]];
        for (unsigned j = digits[i] == 1 ? 1 : 0; j < 4; j++, x++)
            if (x >= 17 && x <= 123)
                c[2 * (x - 17)] |= (uint32_t)glyph[j] << (y - 32);
        x++;
    }
    if (percent) {
        const uint8_t sign[] = {18, 8, 4, 18};
        for (int j = 0; j < 4; j++)
            c[2 * (x + j - 17)] |= (uint32_t)sign[j] << (y - 32);
    }
}
