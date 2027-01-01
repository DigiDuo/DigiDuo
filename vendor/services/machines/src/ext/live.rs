//! The extended rows' values in effect per track (finding 179): what the stock mirror (`0x80003340`) and its locked mask (`0x47db461c`) are for the 71 stock
//! indexes. A trig's extended locks (`event.rs`) set a row's bit and value; the stock restore and the mask clear of the next trig take them back (the stock
//! semantics: a lock lasts until the track's next trig); a knob turn or a temporary set (`vfunc_31`, `vfunc_13`) puts the turned value in effect as the stock
//! mirror write does, which sets no bit of the locked mask, so it lasts across trigs until the trig of a new sound (finding 188 H1, 190). A row without a bit takes its value from the track's active sound (`value` of `dks/src/ext.rs`, the one place S4 reads per block).
//!
//! One static (`DKRT_EXT_LIVE`): the sequencer writes it in the audio interrupt, the UI task through the setters; each entry is a word or a halfword, so a reader
//! sees either the old or the new value of a row.
use super::lanes::TRACKS;
use super::slab::{FIRST, MAX};
use core::ptr::addr_of_mut;

/// Per track: the rows a trig's lock holds (bit e % 32 of word e / 32; written only by the sequencer hooks in the audio interrupt), the rows a knob turn or a
/// temporary set (CC, NRPN) holds (one byte a row, written by the UI and MIDI tasks with single byte stores and cleared by the interrupt: no read-modify-write
/// of a word that another task writes, finding 188 L2), and their values.
#[repr(C)]
pub struct Live {
    lock: [[u32; 2]; TRACKS],
    turn: [[u8; MAX]; TRACKS],
    value: [[i16; MAX]; TRACKS],
    // Store 1 after publishing any edit. Only the block interrupt
    // consumes it. Concurrent UI/MIDI writers never clear each other.
    changed: [u8; TRACKS],
}

impl Live {
    pub const fn new() -> Live {
        Live {
            lock: [[0; 2]; TRACKS],
            turn: [[0; MAX]; TRACKS],
            value: [[0; MAX]; TRACKS],
            changed: [0; TRACKS],
        }
    }

    fn row(track: u32, x: u32) -> Option<(usize, usize)> {
        let e = x.checked_sub(FIRST)? as usize;
        ((track as usize) < TRACKS && e < MAX).then_some((track as usize, e))
    }

    /// Bit `e` of a lock mask.
    fn bit(m: &[u32; 2], e: usize) -> bool {
        m[(e >> 5) & 1] >> (e & 31) & 1 != 0
    }

    /// A lock of a trig: extended index `x` of `track` is `v` until the track's next trig (the stock applier sets the row's bit of the locked mask). The lock
    /// overwrites a turned value, as the stock applier overwrites the mirror.
    pub fn hold(&mut self, track: u32, x: u32, v: i32) {
        if let Some((t, e)) = Self::row(track, x) {
            self.value[t][e] = v as i16;
            self.turn[t][e] = 0;
            self.lock[t][(e >> 5) & 1] |= 1 << (e & 31);
            self.changed[t] = 1;
        }
    }

    /// A knob turn or a temporary set: extended index `x` of `track` is `v` until the trig of a new sound (the stock mirror write `0x4002d7a4`, which sets no
    /// bit of the locked mask: the stock restore leaves the value in effect).
    pub fn turn(&mut self, track: u32, x: u32, v: i32) {
        if let Some((t, e)) = Self::row(track, x) {
            self.value[t][e] = v as i16;
            self.turn[t][e] = 1;
            self.changed[t] = 1;
        }
    }

    /// A store of row `e` in the sound that plays on `track` (a set or a paste, `vfunc_31`, `vfunc_15`): the sound's new value is in effect, as the stock
    /// store lists the index as changed and its listeners write the mirror (a turn sets the row again after, `turn`).
    pub fn forget_turn(&mut self, track: u32, e: usize) {
        if (track as usize) < TRACKS && e < MAX {
            self.turn[track as usize][e] = 0;
            self.changed[track as usize] = 1;
        }
    }

    /// The stock restore of a new trig (`0x400d9210`): the rows a lock held go back to the sound's value, and only those (a turned row whose lock overwrote it
    /// included); a turned or CC-set row keeps its value.
    pub fn release_locks(&mut self, track: u32) {
        let t = track as usize;
        if t >= TRACKS {
            return;
        }
        let held = self.lock[t];
        if held == [0; 2] {
            return;
        }
        self.lock[t] = [0; 2];
        for e in 0..MAX {
            if Self::bit(&held, e) {
                self.turn[t][e] = 0;
            }
        }
        self.changed[t] = 1;
    }

    /// Every row of `track` back to its sound's value (the trig of a new sound: the stock code copies the whole sound into the mirror, `0x400d9328`).
    pub fn release(&mut self, track: u32) {
        let t = track as usize;
        if t < TRACKS {
            self.lock[t] = [0; 2];
            self.turn[t] = [0; MAX];
            self.changed[t] = 1;
        }
    }

    /// Called only in the audio interrupt. A held row remains in
    /// effect until released, even when its block can be reused.
    pub fn take_changed(&mut self, t: usize) -> bool {
        core::mem::take(&mut self.changed[t]) != 0
    }

    /// The rows of `track` held now (bit e), 0 past the tracks: the block pass reads it once a track.
    pub fn mask(&self, track: usize) -> u64 {
        if track >= TRACKS {
            return 0;
        }
        let mut m = self.lock[track];
        for e in 0..MAX {
            if self.turn[track][e] != 0 {
                m[(e >> 5) & 1] |= 1 << (e & 31);
            }
        }
        m[0] as u64 | (m[1] as u64) << 32
    }

    /// The held value of row `e` of `track` (whatever the mask says; `e` and `track` in range).
    pub fn value(&self, track: usize, e: usize) -> i32 {
        self.value[track][e] as i32
    }

    /// The held value of row `e` of `track`, `None` when the sound's value is in effect.
    pub fn held(&self, track: u32, e: usize) -> Option<i32> {
        let t = track as usize;
        (t < TRACKS && e < MAX && (Self::bit(&self.lock[t], e) || self.turn[t][e] != 0))
            .then(|| self.value[t][e] as i32)
    }
}

impl Default for Live {
    fn default() -> Self {
        Self::new()
    }
}

#[no_mangle]
pub static mut DKRT_EXT_LIVE: Live = Live::new();

/// The values in effect (written by the sequencer hooks, read by `value`).
pub fn live() -> &'static mut Live {
    // SAFETY: a word or halfword per access (module doc); the hooks are the only writers.
    unsafe { &mut *addr_of_mut!(DKRT_EXT_LIVE) }
}

#[cfg(test)]
mod tests;
