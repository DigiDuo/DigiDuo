/* DT2 1.17: the entire row area is Overbridge audio. Only read the header.
 * One diagnostic word and one track word per block while not transferring.
 * Reconstruct the heartbeat in the ISR, never from the slower watchdog poll. */
static volatile u32 dl_diag_words[DL_DG_WORDS];
static volatile u32 dl_track_words[16];

static void dl_header_receive(const volatile u16 *rec)
{
    const u32 tag = rec[2], beat = rec[3];
    const u32 last = dl_diag_words[1];
    const u32 delta = (beat - last) & 0xffffu;
    const u32 a = (u32)rec[6] | ((u32)rec[7] << 16);
    const u32 b = (u32)rec[8] | ((u32)rec[9] << 16);
    const u32 stats = (tag & 0xc000u) == 0x4000u;
    if (tag != DL_DG_MAGIC && tag != DL_ACK_MAGIC && !stats)
        return;
    /* A halted DSP alternates two old records. Never count the older ring,
     * including when the low counter rolls over from 65535 to zero. */
    if (!dl_diag_words[0]) {
        dl_diag_words[1] = beat;
        dl_diag_words[0] = DL_DG_MAGIC | (DL_DG_WORDS << 16);
    } else if (delta && delta < 0x8000u) {
        dl_diag_words[1] = last + delta;
    } else {
        return;
    }
    if (tag == DL_DG_MAGIC) {
        u32 index = beat & 31u;
        if (index > 1)
            dl_diag_words[index] = a;
        dl_track_words[beat & 15u] = b;
    } else if (stats) {
        u32 (*feed)(u32, u32, u32) = dl_stats_cb;
        if (feed)
            feed(DL_STATS_MAGIC | ((tag & 63u) << 16) | ((tag >> 6) << 24), a, b);
    }
}

int dl_diag(u32 *out, u32 n)
{
    if (!dl_diag_words[0])
        return -2;
    if (n > DL_DG_WORDS)
        n = DL_DG_WORDS;
    for (u32 j = 0; j < n; ++j)
        out[j] = dl_diag_words[j];
    return (int)n;
}

int32_t dk_dsp_link_track_word(dk_dsp_link *dl, uint32_t track, uint32_t *out)
{
    (void)dl;
    if (track >= 16u)
        return -46;
    if (!out || !dl_diag_words[0])
        return -1;
    *out = dl_track_words[track];
    return 0;
}
