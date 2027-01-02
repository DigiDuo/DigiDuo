/* cc -std=c11 -Wall -Wextra -Werror tests/arp.c -o /tmp/arp && /tmp/arp */
#include <assert.h>
#include <string.h>
#include "../vendor/runtime/platform/voice-pool/src/arp-store.h"

static uint8_t kit[0x34 + 16 * 0x450];
const volatile uint8_t *volatile vp_kit = kit;
static arp_config stored[16];
static unsigned writes;

int32_t dkrt_settings_put(const uint8_t *key, const uint8_t *value, uint32_t len)
{
    assert(!strcmp((const char *)key, "voice/arp1"));
    assert(len == sizeof stored);
    memcpy(stored, value, len);
    writes++;
    return 0;
}

static void storage(void)
{
    arp_init(0);
    for (int t = 0; t < 16; t++) {
        const arp_config *c = &vp_arp[t];
        assert(!c->mode && c->speed == 13 && c->range == 1 && c->nlen == 14);
        assert(c->length == 16 && !c->muted && c->previous == 1);
    }
    /* MANUAL SLICE owns every byte of its sound. */
    uint8_t *stock = kit + 0x34;
    stock[0xa2] = 6;
    memset(stock + 0x140, 123, 768);
    vp_arp[0].mode = ARP_UP;
    arp_save();
    assert(writes == 1);
    for (int i = 0; i < 768; i++)
        assert(stock[0x140 + i] == 123);
    arp_init(stored);
    assert(vp_arp[0].mode == ARP_UP);
    /* OneShot -> fresh Wavetone, then load a preset with arp explicitly off. */
    stock[0xa2] = 18;
    memcpy(stock + 0x140, "DKX1\022", 5);
    arp_follow(0);
    assert(arp_play[0].mode == ARP_UP);
    arp_load();
    assert(vp_arp[0].mode == ARP_UP);
    arp_toggle(&vp_arp[0]);
    arp_save();
    arp_load();
    assert(!vp_arp[0].mode);
    stock[0xa2] = 0;
    arp_follow(0);
    assert(arp_play[0].mode == ARP_OFF);
    /* A synth config follows the preset, not the track. */
    uint8_t *s = stock + 0x450;
    s[0xa2] = 17;
    memcpy(s + 0x140, "DKX1\021", 5);
    vp_arp[1].mode = ARP_DOWN;
    vp_arp[1].muted = 0x8001;
    vp_arp[1].offsets[4] = -12;
    arp_save();
    assert(writes == 1);
    for (unsigned i = 60; i < 64; i++) {
        uint8_t *row = s + 0x140 + 12 * i;
        assert(!memcmp(row, row + 8, 4));
    }
    memcpy(s + 0x450, s, 0x450);
    arp_load();
    assert(!memcmp(&vp_arp[1], &vp_arp[2], sizeof(arp_config)));
    assert(vp_arp[2].mode == ARP_DOWN && vp_arp[2].offsets[4] == -12);
    s[0x140 + 61 * 12 + 1] = 255;
    arp_follow(1);
    assert(arp_play[1].mode == ARP_OFF);
}

static void select_machine(uint8_t type)
{
    uint8_t *sound = kit + 0x34;
    memset(sound, 0, 0x450);
    sound[0xa2] = type;
    if (type >= 16 && type <= 19) {
        memcpy(sound + 0x140, "DKX1", 4);
        sound[0x144] = type;
    }
}

static void machine_changes(void)
{
    /* Six samplers, four synths and XFade. MIDI (5) is not an audio machine. */
    static const uint8_t types[] = {0, 1, 2, 3, 6, 4, 16, 17, 18, 19, 20};
    memset(kit, 0, sizeof kit);
    for (unsigned i = 0; i < sizeof types; i++) {
        for (unsigned j = 0; j < sizeof types; j++) {
            if (i == j)
                continue;
            select_machine(types[i]);
            arp_init(0);
            arp_config expected = vp_arp[0];
            expected.mode = expected.previous = ARP_DOWN;
            expected.speed = 7;
            expected.length = 9;
            expected.offsets[2] = -7;
            expected.muted = 0x12;
            vp_arp[0] = expected;
            arp_save();
            select_machine(types[j]);
            arp_follow(0);
            assert(!memcmp(&arp_play[0], &expected, sizeof expected));
            arp_load();
            assert(!memcmp(&vp_arp[0], &expected, sizeof expected));
            assert(!arp_play[1].mode);
            arp_toggle(&vp_arp[0]);
            arp_save();
            select_machine(types[i]);
            arp_load();
            assert(!vp_arp[0].mode);
        }
    }
    /* Loading a saved sound is distinct from choosing a machine. */
    select_machine(16);
    arp_init(0);
    arp_config preset = vp_arp[0];
    preset.mode = preset.previous = ARP_UP;
    put_preset(preset_slot(0), &preset);
    arp_follow(0);
    select_machine(20);
    arp_load();
    assert(vp_arp[0].mode == ARP_UP);
    select_machine(19);
    arp_default(&preset);
    put_preset(preset_slot(0), &preset);
    arp_load();
    assert(!vp_arp[0].mode);
}

static void note(arp_track *t, uint8_t pitch, int down)
{
    arp_key k = {.pitch = pitch, .key = (int8_t)pitch, .live = 1, .velocity = 24320};
    arp_key_event(t, &k, down);
}

static void order(int mode, const unsigned char *pitches, unsigned count)
{
    arp_track t = {0};
    arp_config c;
    arp_default(&c);
    c.mode = mode;
    c.range = 2;
    note(&t, 64, 1);
    note(&t, 60, 1);
    note(&t, 67, 1);
    for (unsigned i = 0; i < count; i++) {
        arp_key k;
        assert(arp_next(&t, &c, &k));
        assert(k.pitch == pitches[i] && k.velocity == 24320);
        arp_advance(&t, 2700000, 0);
    }
}

static void first_muted(void)
{
    arp_config cfg;
    arp_default(&cfg);
    cfg.mode = ARP_UP;
    cfg.muted = 1;
    cfg.length = 4;
    arp_track t = {0};
    note(&t, 64, 1);
    note(&t, 60, 1);
    note(&t, 67, 1);
    arp_key k;
    assert(!arp_next(&t, &cfg, &k));
    arp_advance(&t, 2700000, 0);
    assert(arp_next(&t, &cfg, &k) && k.pitch == 60);
    assert((k.left + 14399) / 14400 == 100);
    cfg.nlen = 127;
    arp_advance(&t, 2700000, 0);
    assert(arp_next(&t, &cfg, &k) && k.pitch == 64 && !k.left);
    note(&t, 64, 0);
    arp_advance(&t, 2700000, 0);
    assert(arp_next(&t, &cfg, &k) && k.pitch == 67);
    cfg.muted = 0;
    cfg.offsets[0] = -64;
    arp_advance(&t, 2700000, 0);
    assert(!arp_next(&t, &cfg, &k));
}

int main(void)
{
    int8_t counts[9] = {0};
    assert(arp_delta(&counts[1], 1, 23) == 0);
    assert(arp_delta(&counts[3], 3, 24) == 1);
    assert(arp_delta(&counts[1], 1, 1) == 1);
    assert(arp_delta(&counts[2], 2, 60) == 5);
    assert(arp_delta(&counts[8], 8, -60) == -5);
    assert(arp_delta(&counts[4], 4, 60) == 6);
    assert(arp_delta(&counts[5], 5, 5) == 0);
    assert(arp_delta(&counts[5], 5, -10) == -1);

    storage();
    machine_changes();
    arp_config shortcut = {.mode = ARP_DOWN, .previous = ARP_DOWN};
    arp_toggle(&shortcut);
    assert(!shortcut.mode && shortcut.previous == ARP_DOWN);
    arp_toggle(&shortcut);
    assert(shortcut.mode == ARP_DOWN);
    assert(!arp_held(1, 450) && arp_held(1, 451));
    assert(arp_held(UINT32_MAX - 50, 399) && !arp_held(UINT32_MAX - 50, 398));
    first_muted();
    order(ARP_TRUE, (unsigned char[]){64,60,67,76,72,79,64}, 7);
    order(ARP_UP, (unsigned char[]){64,67,72,76,79,60,64}, 7);
    order(ARP_DOWN, (unsigned char[]){64,60,79,76,72,67,64}, 7);
    order(ARP_CYCLE, (unsigned char[]){64,67,64,60,76,79,76,72,64}, 9);
    arp_track t = {0};
    arp_config c;
    arp_default(&c);
    c.mode = ARP_TRUE;
    c.muted = 2;
    c.offsets[2] = -12;
    c.length = 3;
    note(&t, 64, 1);
    note(&t, 60, 1);
    note(&t, 67, 1);
    arp_key k;
    assert(arp_next(&t, &c, &k) && k.pitch == 64);
    arp_advance(&t, 2700000, 0);
    assert(!arp_next(&t, &c, &k));
    arp_advance(&t, 2700000, 0);
    assert(arp_next(&t, &c, &k) && k.pitch == 48);
    arp_advance(&t, 2700000, 0);
    assert(arp_next(&t, &c, &k) && k.pitch == 67);
    note(&t, 64, 0);
    note(&t, 60, 0);
    note(&t, 67, 0);
    assert(!t.count);
    c.muted = 0;
    c.offsets[2] = 0;
    note(&t, 60, 1);
    for (int block = 0; block < 1500; block++) {
        assert(arp_next(&t, &c, &k) == (block % 375 == 0 || block % 375 == 188));
        arp_advance(&t, 14400, 0);
    }
    arp_track seq = {0};
    arp_key short_note = {.key = 42, .pitch = 42, .left = 28800};
    arp_key_event(&seq, &short_note, 1);
    arp_advance(&seq, 14400, 0);
    assert(seq.count == 1);
    arp_advance(&seq, 14400, 0);
    assert(seq.count == 0);
}
