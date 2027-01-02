/* Exercise the real frame path with a deterministic allocator and input triad.
 */
#include "../vendor/runtime/platform/voice-pool/src/pool.c"
#include <assert.h>
#include <stdio.h>
#include <string.h>
volatile uint8_t vp_frame_buf[4096];
volatile int32_t vp_pitch[16], vp_amp_left[32], vp_block_ticks = 14400;
volatile uint16_t vp_velocity[16];
const int32_t vp_len_table[129] = {0};
volatile uint32_t vp_rec_lit;
uint8_t kit[0x34 + 16 * 0x450];
const volatile uint8_t *volatile vp_kit = kit;
arp_config arp_play[16];
uint8_t vp_analog[16], vp_vcm[16];
uint32_t vp_analog_assign(uint32_t a, uint32_t b) { return 0; }
int32_t vp_analog_cents(uint32_t a, uint32_t b, uint32_t c, uint32_t d) {
  return 0;
}
void vp_analog_sound(uint32_t a, uint32_t b, volatile uint8_t *c) {}
void arp_follow(unsigned t) {}
uint32_t vp_stock_not_midi(void *p, uint32_t t) { return 1; }
uint32_t vp_plan(const uint8_t counts[16], uint16_t masks[17]) {
  masks[16] = 65535;
  return 1;
}
uint32_t vp_select(uint32_t t, uint32_t allow, uint32_t used, uint32_t held,
                   uint32_t tails, uint32_t own, const uint32_t age[16]) {
  unsigned avail = allow & ~used;
  if (avail & ~held)
    avail &= ~held;
  return avail ? __builtin_ctz(avail) : 16;
}
static unsigned learn, mode;
void chord_learn_note(unsigned track, unsigned pitch) { learn++; }
unsigned chord_expand(unsigned t, unsigned p, uint8_t out[16]) {
  out[0] = p;
  out[1] = p + 4;
  out[2] = p + 7;
  return mode;
}
static void frame(int kind, int key, int live) {
  wr16(F_TRIG, kind == 1);
  wr16(F_FTRIG, kind == 1);
  wr16(F_REL, 0);
  wr16(F_FREL, 0);
  wr16(F_EVT1, kind == 1);
  if (kind) {
    g_q[g_nq++] = (event){.kind = kind,
                          .track = 0,
                          .live = live,
                          .note = key,
                          .idx = -1,
                          .pitch = key << 16,
                          .vel = 24000,
                          .flags = FLAG_FILTER | FLAG_SAMPLE};
    if (kind == 1) {
      vp_pitch[0] = key << 16;
      wr16(WORD_OFF[W_PITCH], key << 8);
    }
  }
  vp_frame();
}
int gates(void) {
  int n = 0;
  for (int i = 0; i < 16; i++)
    n += active(g_v + i);
  return n;
}
int main(void) {
  int m[] = {0, 1, 2, 3, 4, 6, 16, 17, 18, 19, 20};
  for (int i = 0; i < 11; i++) {
    memset(g_v, 0, sizeof g_v);
    g_init = 0;
    kit[0x34 + 0xa2] = m[i];
    wr16(WORD_OFF[W_TYPE], m[i]);
    mode = 3;
    arp_play[0].mode = 0;
    frame(1, 60, 1);
    assert(gates() == 3);
    frame(1, 64, 1);
    assert(gates() == 6);
    mode = 0;
    frame(2, 60, 1);
    assert(gates() == 3);
    frame(2, 64, 1);
    assert(!gates());
    mode = 3;
    frame(1, 60, 0);
    assert(gates() == 1);
    frame(2, 60, 0);
    assert(!gates());
    mode = 3;
    frame(1, 60, 1);
    assert(gates() == 3);
    g_q[g_nq++] = (event){.kind = 2, .track = 0, .live = 1, .note = 60};
    frame(1, 60, 1);
    assert(gates() == 3);
    frame(2, 60, 1);
    assert(!gates());
    mode = 17;
    frame(1, 61, 1);
    assert(!gates() && !rd16(F_TRIG));
    frame(2, 61, 1);
    mode = 3;
    arp_play[0] = (arp_config){
        .mode = ARP_UP, .length = 16, .speed = 13, .range = 1, .nlen = 14};
    frame(1, 60, 1);
    assert(arp[0].count == 3);
    frame(1, 64, 1);
    assert(arp[0].count == 5);
    frame(2, 60, 1);
    assert(arp[0].count == 3);
    frame(2, 64, 1);
    assert(!arp[0].count);
    for (int j = 0; j < 8; j++)
      frame(0, 0, 0);
    assert(!gates());
    uint8_t preview_notes[] = {36, 50, 70};
    vp_chord_preview(0, preview_notes, 3);
    frame(0, 0, 0);
    assert(gates() == 3);
    assert(!arp[0].count);
    for (int j = 0; j < 760; j++)
      frame(0, 0, 0);
    assert(!gates());
  }
  assert(learn == 77);
  kit[0x34 + 0xa2] = 5;
  vp_chord_preview(0, (uint8_t[]){60}, 1);
  assert(!preview.count);
  puts("PASS 11 live gate, overlap, release, arp, memory mute, preview, MIDI "
       "guard");
}
