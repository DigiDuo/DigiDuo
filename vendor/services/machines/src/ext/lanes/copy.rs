//! The twins of the stock copy, paste and shift functions of a track's locks (finding 179 §2.1). The stock functions walk the lanes whose byte 1 is the track
//! number, so they never see an extended lane (byte 1 `TAG | track`); each hook runs the stock function, then its twin here does the same to the extended lanes.
//! The step clears that the stock pastes run first (`0x40054b5c` → `0x40040962`) reach `Lanes::clear_step` through their own hook.
use super::{tagged, Lanes, LANE, NONE, STEPS, TRACKS};

/// The clipboard of a page or track copy (the stock `Clipboard` buffer, finding 179 §2.1): the pattern's lane block copied at `+0x6a9` (the 80 lanes, unaligned), the
/// source track as a big-endian long at `+0x177bc`.
pub const CLIP_LANES: usize = 0x6a9;
pub const CLIP_TRACK: usize = 0x177bc;

impl Lanes {
    /// The extended lanes of `src_track` in `src` copied to `dst_track` of this block (the twin of the stock track copy `0x40040d68`): every step's value; the
    /// counts of the track recounted.
    pub unsafe fn copy_track_from(&self, src: &Lanes, src_track: u32, dst_track: u32) {
        if src_track as usize >= TRACKS || dst_track as usize >= TRACKS {
            return;
        }
        for i in src.tagged_lanes(src_track) {
            self.write_steps(dst_track, src.index_at(i), 0, STEPS, |s| src.value(i, s));
        }
        self.recount_steps(dst_track, 0, STEPS);
    }

    /// Page `from` of `track`'s extended lanes copied over page `to` (16 steps; the twin of the stock page copy `0x400559a6`). Whether a lock changed.
    pub unsafe fn copy_page(&self, track: u32, from: u32, to: u32) -> bool {
        const PAGE: usize = 16;
        let (from, to) = (from as usize * PAGE, to as usize * PAGE);
        if track as usize >= TRACKS || from + PAGE > STEPS || to + PAGE > STEPS {
            return false;
        }
        let mut any = false;
        for i in self.tagged_lanes(track) {
            for s in 0..PAGE {
                let v = self.value(i, from + s);
                any |= v != self.value(i, to + s);
                self.put(i, to + s, v);
            }
            self.free_if_empty(i);
        }
        self.recount_steps(track, to, PAGE);
        any
    }

    /// The steps `0..len` of `track`'s extended lanes shifted by one as the stock shift `0x40055bd6(_, dir, len)` does (its sequence of neighbour swaps: `dir < 0`
    /// moves every step one earlier, the first to the end; else one later). Whether a lock moved.
    pub unsafe fn rotate(&self, track: u32, dir: i32, len: i32) -> bool {
        if track as usize >= TRACKS || len <= 1 || len as usize > STEPS {
            return false;
        }
        let (mut i, end, by) = if dir < 0 {
            (0, len - 1, 1)
        } else {
            (len - 1, 0, -1)
        };
        let mut any = false;
        while i != end {
            let mut j = i + 1;
            if j >= len {
                j -= len;
            }
            for l in self.tagged_lanes(track) {
                let (a, b) = (self.value(l, i as usize), self.value(l, j as usize));
                any |= a != b;
                self.put(l, i as usize, b);
                self.put(l, j as usize, a);
            }
            i += by;
        }
        self.recount_steps(track, 0, len as usize);
        any
    }

    /// After a stock paste from the clipboard `clip` (`CLIP_LANES`, `CLIP_TRACK`): the extended lanes of the clipboard's track, steps `from .. from + n`, onto
    /// `track`'s steps `to .. to + n` (a page paste `0x40057004`, `0x40057b90`: 16 steps of the copied page onto the current page; a track paste `0x400573a0`,
    /// `0x400582a4`: all 128). A lane is taken only for a row with a lock in the range; the steps of the range are the clipboard's.
    ///
    /// # Safety
    /// `clip` is null or a firmware clipboard buffer.
    pub unsafe fn paste_from(&self, clip: *const u8, track: u32, from: u32, to: u32, n: u32) {
        let (from, to, n) = (from as usize, to as usize, n as usize);
        if clip.is_null() || track as usize >= TRACKS || from + n > STEPS || to + n > STEPS {
            return;
        }
        let t = clip.add(CLIP_TRACK);
        let clip_track = u32::from_be_bytes([*t, *t.add(1), *t.add(2), *t.add(3)]);
        let src = clip.add(CLIP_LANES);
        for i in 0..super::LANES {
            let l = src.add(i * LANE);
            let x = *l as u32;
            if !super::extended(x) || tagged(*l.add(1)) != Some(clip_track) {
                continue;
            }
            let at = |s: usize| super::rd16(l.add(2 + 2 * s));
            self.write_steps(track, x, to, n, |s| at(from + s - to));
        }
        self.recount_steps(track, to, n);
    }

    /// Steps `to .. to + n` of the lane of `x` on `track` take `value(step)`; the lane is taken only when a value is a lock, and freed when left without one.
    unsafe fn write_steps(
        &self,
        track: u32,
        x: u32,
        to: usize,
        n: usize,
        value: impl Fn(usize) -> i32,
    ) {
        let lane = match self.find(track, x) {
            Some(i) => Some(i),
            None if (to..to + n).any(|s| value(s) >= 0) => self.lane_for(track, x),
            None => None,
        };
        let Some(i) = lane else {
            return;
        };
        for s in to..to + n {
            let v = value(s);
            self.put(i, s, if v >= 0 { v } else { NONE });
        }
        self.free_if_empty(i);
    }

    unsafe fn recount_steps(&self, track: u32, from: usize, n: usize) {
        for s in from..(from + n).min(STEPS) {
            self.recount(track, s as u32);
        }
    }
}
