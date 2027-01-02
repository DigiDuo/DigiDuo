// Exercise the DT2 packet receiver without a USB host or a device.
#include <assert.h>
#include <stdint.h>
#include <string.h>
typedef unsigned short u16;
typedef unsigned int u32;
typedef void dk_dsp_link;
#define DL_DG_WORDS 32u
#define DL_DG_MAGIC 0xd1a6u
#define DL_ACK_MAGIC 0xa5d1u
#define DL_STATS_MAGIC 0x57a7u
static u32 (*volatile dl_stats_cb)(u32, u32, u32);
#include "../src/cf/header-reply.h"

static u32 pages;
static u32 receive(u32 tag, u32 a, u32 b)
{
    assert(tag == 0xd11657a7 && a == 0x12345678 && b == 0xabcdef04);
    return ++pages;
}

int main(void)
{
    u16 record[0xabc / 2] = {0}, original[0xabc / 2];
    u32 words[32], value;
    // Treat all sample bytes as hostile to the packet parser.
    memset(record + 14, 0xa5, sizeof(record) - 28);
    record[0x60/2] = DL_ACK_MAGIC;
    record[0xb4/2] = DL_DG_MAGIC;
    dl_header_receive(record);
    assert(dl_diag(words, 32) < 0);
    record[2] = DL_DG_MAGIC;
    for (u32 i = 0xffe0; i < 0x10020; i++) {
        record[3] = i;
        record[6] = i;
        record[7] = 0x1234;
        record[8] = i;
        record[9] = 0x5678;
        memcpy(original, record, sizeof record);
        dl_header_receive(record);
        assert(!memcmp(original, record, sizeof record));
    }
    assert(dl_diag(words, 32) == 32 && words[0] == 0x20d1a6 && words[1] == 0x1001f);
    for (u32 i = 2; i < 32; ++i)
        assert(words[i] == 0x12340000 + i);
    for (u32 i = 0; i < 16; ++i) {
        assert(!dk_dsp_link_track_word(0, i, &value));
        assert(value == 0x56780010 + i);
    }
    // A stopped DSP presents the same two rings for longer than the watchdog.
    for (u32 i = 0; i < 6000; ++i) {
        record[3] = 30 + (i & 1);
        dl_header_receive(record);
    }
    assert(dl_diag(words, 2) == 2 && words[1] == 0x1001f);
    record[2] = DL_ACK_MAGIC;
    record[3] = 32;
    dl_header_receive(record);
    assert(dl_diag(words, 2) == 2 && words[1] == 0x10020);
    dl_stats_cb = receive;
    record[2] = 0x4000 | (0xd1 << 6) | 22;
    record[3] = 33;
    record[6] = 0x5678;
    record[7] = 0x1234;
    record[8] = 0xef04;
    record[9] = 0xabcd;
    dl_header_receive(record);
    assert(pages == 1 && dl_diag(words, 2) == 2 && words[1] == 0x10021);
}
