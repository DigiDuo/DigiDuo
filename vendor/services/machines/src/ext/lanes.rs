//! The p-locks of extended rows in the stock pattern lock lanes (finding 174 §3.2, §3.4; finding 179). A pattern's lane block (`PatternParamLocks`, its vtable +0x28)
//! holds 80 lanes of `0x102` bytes: byte 0 the mirror index (`0xff`: free), byte 1 the track, then 128 s16 step values (-1: no lock); behind them the stock lookup
//! `[16][0x47]` (track, index) to lane at `+0x50a0`, and the per-step lock counts `[16][128]` at `+0x5510`. The lookup has no room for an extended index
//! (`0x47..0x79`), so an extended lock is a lane with byte 0 = the extended index and byte 1 = `TAG | track`, found by a scan of the 80 lanes. The tag keeps every
//! stock walker away from it (finding 179 §2): the copy, paste, move and clear functions that walk all lanes match byte 1 against a track number and some of them
//! index the lookup with byte 0, which for an extended index is the next track's row; a lane they never match cannot be written out of place. The stock recount does
//! not count it either; `recount` here does (the stock recount of the same step leaves it out again until the next extended edit).
//!
//! The saved form of the lanes (the pattern's storage copy, the same 80 lanes) holds a storage id in byte 0 (`id.rs`): `save` writes the extended lanes' ids after the
//! stock converter, `load` reads them back after the stock loader, which skips them (ids `>= 0x4d`).
use super::id;
use super::slab::{FIRST, MAX};

/// The lanes, their size, the steps of a lane and the tracks.
pub const LANES: usize = 80;
pub const LANE: usize = 0x102;
pub const STEPS: usize = 128;
pub const TRACKS: usize = 16;
/// The per-step lock counts of the block: `[TRACKS][STEPS]` bytes.
pub const COUNTS: usize = 0x5510;
/// A free lane's bytes 0 and 1, and "no lock".
const FREE: u8 = 0xff;
const NONE: i32 = -1;
/// Byte 1 of an extended lane: `TAG | track`; no stock track number (0..15, 16 the FX track) has the bit, and the stock lane loader skips a byte 1 `>= 0x10`.
pub const TAG: u8 = 0x20;

/// The track of an extended lane's byte 1, `None` for a stock lane's or a free one.
fn tagged(b1: u8) -> Option<u32> {
    (b1 & 0xf0 == TAG).then_some((b1 & 0x0f) as u32)
}

unsafe fn rd16(p: *const u8) -> i32 {
    (((*p as u16) << 8) | *p.add(1) as u16) as i16 as i32
}

unsafe fn wr16(p: *mut u8, v: i32) {
    *p = (v >> 8) as u8;
    *p.add(1) = v as u8;
}

/// Whether `x` is an extended mirror index.
pub fn extended(x: u32) -> bool {
    (FIRST..FIRST + MAX as u32).contains(&x)
}

/// The lane block of one pattern (`LANES * LANE` bytes of lanes, the counts at `COUNTS`).
pub struct Lanes {
    base: *mut u8,
}

impl Lanes {
    /// The lanes at `block`; `None` for a null block (the firmware's "no pattern").
    ///
    /// # Safety
    /// `block` is null or a firmware lane block (`COUNTS + TRACKS * STEPS` bytes).
    pub unsafe fn of_block(block: *mut u8) -> Option<Lanes> {
        (!block.is_null()).then_some(Lanes { base: block })
    }

    fn lane(&self, i: usize) -> *mut u8 {
        unsafe { self.base.add(i * LANE) }
    }

    pub(crate) unsafe fn value(&self, i: usize, step: usize) -> i32 {
        rd16(self.lane(i).add(2 + 2 * step))
    }

    /// The lane of extended index `x` on `track`.
    pub unsafe fn find(&self, track: u32, x: u32) -> Option<usize> {
        (0..LANES).find(|&i| {
            let l = self.lane(i);
            *l as u32 == x && tagged(*l.add(1)) == Some(track)
        })
    }

    fn valid(track: u32, step: u32, x: u32) -> bool {
        (track as usize) < TRACKS && (step as usize) < STEPS && extended(x)
    }

    /// The lock of `x` on `track` at `step`, -1 for none (the stock getter's answer).
    pub unsafe fn get(&self, track: u32, step: u32, x: u32) -> i32 {
        if !Self::valid(track, step, x) {
            return NONE;
        }
        match self.find(track, x) {
            Some(i) => self.value(i, step as usize),
            None => NONE,
        }
    }

    /// Whether `x` on `track` has a lock at `step`.
    pub unsafe fn has(&self, track: u32, step: u32, x: u32) -> bool {
        self.get(track, step, x) >= 0
    }

    /// Lock `x` on `track` at `step` to `v` (`v >= 0`); the first free lane when `x` has none yet. False when nothing was written: an argument out of range or all
    /// 80 lanes taken (the stock "Lock mem full" case).
    pub unsafe fn set(&self, track: u32, step: u32, x: u32, v: i32) -> bool {
        if !Self::valid(track, step, x) || !(0..=0x7fff).contains(&v) {
            return false;
        }
        let Some(i) = self.lane_for(track, x) else {
            return false;
        };
        // A live sweep overwrites the same step many times. Only the
        // first write can change the number of occupied lanes.
        let slot = self.lane(i).add(2 + 2 * step as usize);
        let new_lock = rd16(slot) < 0;
        wr16(slot, v);
        if new_lock {
            self.recount(track, step);
        }
        true
    }

    /// The lane of extended index `x` on `track`, or the first free lane taken for it (all its steps without a lock); `None` when all 80 are taken.
    pub(crate) unsafe fn lane_for(&self, track: u32, x: u32) -> Option<usize> {
        if let Some(i) = self.find(track, x) {
            return Some(i);
        }
        let i = (0..LANES).find(|&i| *self.lane(i) == FREE)?;
        let l = self.lane(i);
        *l = x as u8;
        *l.add(1) = TAG | track as u8;
        for s in 0..STEPS {
            wr16(l.add(2 + 2 * s), NONE);
        }
        Some(i)
    }

    /// Step `step` of lane `i` is `v` (-1: no lock), the counts not touched.
    pub(crate) unsafe fn put(&self, i: usize, step: usize, v: i32) {
        wr16(
            self.lane(i).add(2 + 2 * step),
            if v >= 0 { v } else { NONE },
        );
    }

    /// Lane `i` is freed when it holds no lock.
    pub(crate) unsafe fn free_if_empty(&self, i: usize) {
        if (0..STEPS).all(|s| self.value(i, s) < 0) {
            let l = self.lane(i);
            *l = FREE;
            *l.add(1) = FREE;
        }
    }

    /// The lanes of the extended locks of `track`, in lane order.
    pub(crate) unsafe fn tagged_lanes(&self, track: u32) -> impl Iterator<Item = usize> + '_ {
        (0..LANES).filter(move |&i| {
            let l = self.lane(i);
            // SAFETY: lane `i` lies in the block (`of_block`)
            unsafe { extended(*l as u32) && tagged(*l.add(1)) == Some(track) }
        })
    }

    /// The extended index of lane `i`.
    pub(crate) unsafe fn index_at(&self, i: usize) -> u32 {
        *self.lane(i) as u32
    }

    /// Clear the lock of `x` on `track` at `step`; a lane left without locks is freed. False when there was no lock.
    pub unsafe fn clear(&self, track: u32, step: u32, x: u32) -> bool {
        if !Self::valid(track, step, x) {
            return false;
        }
        let Some(i) = self.find(track, x) else {
            return false;
        };
        if self.value(i, step as usize) < 0 {
            return false;
        }
        self.put(i, step as usize, NONE);
        self.free_if_empty(i);
        self.recount(track, step);
        true
    }

    /// The count of locks of `track` at `step` (every lane of the track, as the stock recount `0x40040650`).
    pub unsafe fn recount(&self, track: u32, step: u32) {
        let n = (0..LANES)
            .filter(|&i| {
                let l = self.lane(i);
                let b1 = *l.add(1);
                *l != FREE
                    && (b1 as u32 == track || tagged(b1) == Some(track))
                    && self.value(i, step as usize) >= 0
            })
            .count();
        *self
            .base
            .add(COUNTS + track as usize * STEPS + step as usize) = n as u8;
    }

    /// Each extended lock of `track` at `step`, `(x, value)`, in lane order.
    pub unsafe fn each_at(&self, track: u32, step: u32, mut f: impl FnMut(u32, i32)) {
        if track as usize >= TRACKS || step as usize >= STEPS {
            return;
        }
        for i in 0..LANES {
            let l = self.lane(i);
            let x = *l as u32;
            if extended(x) && tagged(*l.add(1)) == Some(track) {
                let v = self.value(i, step as usize);
                if v >= 0 {
                    f(x, v);
                }
            }
        }
    }

    /// Clear every extended lock of `track` at `step`, both clamped as the stock clear of a step's locks `0x40040962` does (its twin: a trig removed, a step
    /// cleared before a paste); a lane left without locks is freed. Whether one was cleared.
    pub unsafe fn clear_step(&self, track: i32, step: i32) -> bool {
        let (track, step) = (
            track.clamp(0, TRACKS as i32 - 1) as u32,
            step.clamp(0, STEPS as i32 - 1) as usize,
        );
        let mut any = false;
        for i in 0..LANES {
            let l = self.lane(i);
            if extended(*l as u32) && tagged(*l.add(1)) == Some(track) && self.value(i, step) >= 0 {
                self.put(i, step, NONE);
                self.free_if_empty(i);
                any = true;
            }
        }
        if any {
            self.recount(track, step as u32);
        }
        any
    }

    /// Free every extended lane of `track` (the twin of the stock track clear `0x400e5af8`, which frees the stock lanes of the track and zeroes its counts).
    pub unsafe fn clear_track(&self, track: u32) {
        if track as usize >= TRACKS {
            return;
        }
        for i in 0..LANES {
            let l = self.lane(i);
            if extended(*l as u32) && tagged(*l.add(1)) == Some(track) {
                for s in 0..STEPS {
                    wr16(l.add(2 + 2 * s), NONE);
                }
                *l = FREE;
                *l.add(1) = FREE;
            }
        }
    }

    /// After the stock loader (`0x400dc60a`, which skipped them): the extended lanes of the saved lanes `saved` into this block, at their own lane numbers, with
    /// their step counts.
    ///
    /// # Safety
    /// `saved` is `LANES * LANE` bytes of saved lanes.
    pub unsafe fn load(&self, saved: *const u8) {
        for i in 0..LANES {
            let s = saved.add(i * LANE);
            let (Some(x), Some(track)) = (id::index_of(*s), tagged(*s.add(1))) else {
                continue;
            };
            let l = self.lane(i);
            *l = x as u8;
            *l.add(1) = *s.add(1);
            for step in 0..STEPS {
                let v = rd16(s.add(2 + 2 * step));
                wr16(l.add(2 + 2 * step), if v >= 0 { v } else { NONE });
                if v >= 0 {
                    let c = self.base.add(COUNTS + track as usize * STEPS + step);
                    *c = (*c).wrapping_add(1);
                }
            }
        }
    }

    /// After the stock converter (`0x400dc804`, which wrote a wrong id for them): the storage id of each extended lane into the saved lanes `saved`.
    ///
    /// # Safety
    /// `saved` is `LANES * LANE` writable bytes of saved lanes, written from this block by the stock converter.
    pub unsafe fn save(&self, saved: *mut u8) {
        for i in 0..LANES {
            let l = self.lane(i);
            if tagged(*l.add(1)).is_none() {
                continue;
            }
            if let Some(id) = id::of_index(*l as u32) {
                *saved.add(i * LANE) = id;
            }
        }
    }
}

mod copy;

#[cfg(test)]
mod tests;
