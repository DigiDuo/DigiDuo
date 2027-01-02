// DT2 1.17 reply. +0x04 = tag and low 16 bits of the block counter,
// +0x08 = voice-pool mask, +0x0c/+0x10 = packet words. Stock uses the cycle
// count at +0x00, the halfword at +0x16 and the full rows from +0x1c.
// Keep the beat even while transferring a module or streaming debug stats.
    R0 = DM(2, I2);                       // envelope mask from _vp_render
    DM(2, I4) = R0;
    R3 = DM(_dl_xid);
    R3 = PASS R3;
    R5 = DL_ACK_MAGIC;
    IF NE JUMP _dl_header;                // _dl_ack filled both payload words
    R3 = DM(_dl_stptr);
    R3 = PASS R3;
    IF EQ JUMP _dl_payload;
    // Stats page just sent. _dl_stadv has already advanced the index.
    R3 = DM(_dl_stpage);
    R4 = DL_STATS_PAGES;
    R3 = PASS R3;
    IF EQ R3 = PASS R4;
    R3 = R3 - 1;
    R4 = DM(_dl_stctl + 4);
    R4 = FEXT R4 BY 0:8;
    R4 = LSHIFT R4 BY 6;
    R5 = R3 OR R4;
    R5 = BSET R5 BY 14;
    JUMP _dl_header;
_dl_payload:
    // Diagnostic j = beat % 32, byte offset 180 + 84*(j/2) + 4*(j&1).
    R0 = DM(_dl_beat);
    R3 = FEXT R0 BY 1:4;
    R5 = 84;
    R5 = R3 * R5 (SSI);
    R4 = _dl_private;
    R5 = R5 + R4;
    R3 = FEXT R0 BY 0:1;
    R3 = LSHIFT R3 BY 2;
    R5 = R5 + R3;
    I3 = R5;
    R4 = DM(45, I3);
    DM(3, I4) = R4;
    // One track per block (16 blocks = 10.7 ms per sweep).
    R3 = FEXT R0 BY 0:4;
    R3 = LSHIFT R3 BY 2;
    R4 = _dk_track_word;
    R3 = R3 + R4;
    I3 = R3;
    R4 = DM(0, I3);
    DM(4, I4) = R4;
    R5 = DL_DG_MAGIC;
_dl_header:
    R0 = DM(_dl_beat);
    R0 = LSHIFT R0 BY 16;
    R0 = R0 OR R5;
    DM(1, I4) = R0;
    R3 = 0;
    R0 = DM(_dk_track_word + 64);
    R0 = PASS R0;
    IF EQ JUMP _dl_empty;
    I3 = _dk_track_word;
    LCNTR = 17, DO _dl_next_track UNTIL LCE;
_dl_next_track: DM(I3, M6) = R3;
_dl_empty:
