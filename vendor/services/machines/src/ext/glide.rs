//! The Digitone II's per-block glide of every sound value (DN2 1.12 `0x400db28e`, the same code as DT2 1.17 `0x400d9406`, which glides the Digitakt II's stock
//! words; finding 186 §3): every block, before the mod sources and the LFOs, each value in effect `x` moves a one-pole accumulator `s` (16.16) as the EMAC in
//! fractional mode computes it, `s = (0x03d7·x << 1) + floor(0x7c29·s / 2^15)` (about 3 % of the step a block, 22 ms to 1/e), and the frame gets
//! `(s + 0x8000) >> 16`. The extended rows bypass the stock routine, so the block pass glides them here, per track and row, with the same arithmetic in 32 bits
//! (no 64-bit multiply in the audio interrupt). A turn, a CC and a sound load therefore reach the DSP as on the Digitone II, not as a jump; a trig's lock and its
//! end jump, as the stock applier and restore set the stock accumulators (`jump`).
use super::lanes::TRACKS;
use super::slab::{ENTRY, MAX};
use core::ptr::addr_of_mut;

/// One block of the stock smoother: the new accumulator for value `x` (the stock routine takes the halfword as a signed 16-bit operand).
pub fn smooth(s: i32, x: i32) -> i32 {
    let x = x as i16 as i32;
    let (hi, lo) = (s >> 16, (s & 0xffff) as u32);
    // floor(0x7c29 * s / 2^15) = 2 * 0x7c29 * hi + floor(0x7c29 * lo / 2^15); the sum wraps to 32 bits as the accumulator's 32-bit move does
    let decay = (0x7c29i32.wrapping_mul(hi) << 1).wrapping_add((0x7c29u32 * lo >> 15) as i32);
    (0x03d7 * x << 1).wrapping_add(decay)
}

/// The halfword the frame gets from accumulator `s`.
pub fn out(s: i32) -> i32 {
    ((s as u32).wrapping_add(0x8000) >> 16) as u16 as i16 as i32
}

// Only the prefix occupied by this machine's parameter rows, including the
// header. Comparing actual inputs catches edits made by the stock loader as
// well as UI writes. A hit leaves the previously published DSP block intact.
pub const SLAB_WORDS: usize = (1 + MAX.div_ceil(4)) * ENTRY / 2;
pub const STOCK_WORDS: usize = super::slab::FIRST as usize;

#[derive(Clone, Copy)]
struct Snapshot {
    ty: u32,
    tempo: u32,
    slab: [u16; SLAB_WORDS],
    stock: [u16; STOCK_WORDS],
}

impl Snapshot {
    const EMPTY: Self = Self {
        ty: 0,
        tempo: 0,
        slab: [0; SLAB_WORDS],
        stock: [0; STOCK_WORDS],
    };
}

fn update<const N: usize>(saved: &mut [u16; N], input: &[u16; N]) -> bool {
    #[cfg(target_arch = "m68k")]
    let same = {
        extern "C" {
            fn mf_block_equal(a: *const u16, b: *const u16, pairs: u32) -> u32;
        }
        // The interrupt reads two halfwords per iteration. The 71-word
        // stock mirror has a final halfword that belongs to this track.
        let pairs = N / 2;
        let equal = unsafe { mf_block_equal(saved.as_ptr(), input.as_ptr(), pairs as u32) };
        equal != 0 && (N % 2 == 0 || saved[N - 1] == input[N - 1])
    };
    #[cfg(not(target_arch = "m68k"))]
    let same = saved == input;
    if !same {
        *saved = *input;
    }
    same
}

/// A stock knob, p-lock or LFO can move while the extended rows are stationary.
#[derive(Debug, PartialEq, Eq)]
pub enum Refresh {
    Full,
    Stock,
    None,
}

/// The accumulators of every track and extended row (zero at boot, as the stock ones).
#[repr(C)]
pub struct Glide {
    s: [[i32; MAX]; TRACKS],
    /// per row, `x + 1` when `s` is the fixed point of value `x` (the next block would leave it unchanged), else 0: the pass skips the arithmetic there
    still: [[u16; MAX]; TRACKS],
    saved: [Snapshot; TRACKS],
}

impl Glide {
    pub const fn new() -> Glide {
        Glide {
            s: [[0; MAX]; TRACKS],
            still: [[0; MAX]; TRACKS],
            saved: [Snapshot::EMPTY; TRACKS],
        }
    }

    /// Called once before filling a track. A nonstationary step or jump
    /// invalidates this candidate. Modulation and live edits invalidate it at the call site.
    pub fn refresh(
        &mut self,
        t: usize,
        ty: u32,
        tempo: u32,
        slab: &[u16; SLAB_WORDS],
        stock: &[u16; STOCK_WORDS],
    ) -> Refresh {
        let last = &mut self.saved[t];
        let valid = ty != 0 && last.ty == ty && last.tempo == tempo;
        last.ty = ty;
        last.tempo = tempo;
        let same_rows = update(&mut last.slab, slab);
        let same_stock = update(&mut last.stock, stock);
        if !valid || !same_rows {
            Refresh::Full
        } else if !same_stock {
            Refresh::Stock
        } else {
            Refresh::None
        }
    }

    pub fn invalidate(&mut self, t: usize) {
        self.saved[t].ty = 0;
    }

    /// Row `e` of track `t` jumps to `v` (no glide): what the stock lock applier `0x400d9368` and the restore `0x400d9210` do to the stock accumulators of the
    /// rows a trig locks and gives back (they write `v << 16`), so a lock starts on its value and the sound's value comes back at once.
    pub fn jump(&mut self, t: usize, e: usize, v: i32) {
        if t < TRACKS && e < MAX {
            self.s[t][e] = (v as i16 as i32) << 16;
            self.still[t][e] = 0;
            self.invalidate(t);
        }
    }

    /// Row `e` of track `t` this block, whose value in effect is `x`: the glided value.
    pub fn step(&mut self, t: usize, e: usize, x: i32) -> i32 {
        if t >= TRACKS || e >= MAX {
            return x;
        }
        let key = (x as u16).wrapping_add(1);
        let s = &mut self.s[t][e];
        if self.still[t][e] == key && key != 0 {
            return out(*s);
        }
        let next = smooth(*s, x);
        if next != *s {
            self.saved[t].ty = 0;
        }
        self.still[t][e] = if next == *s { key } else { 0 };
        *s = next;
        out(next)
    }
}

impl Default for Glide {
    fn default() -> Self {
        Self::new()
    }
}

#[no_mangle]
pub static mut DKRT_EXT_GLIDE: Glide = Glide::new();

/// The glide state (the block pass in the audio interrupt is its only user).
pub fn glide() -> &'static mut Glide {
    // SAFETY: one user, the per-block pass of the audio interrupt
    unsafe { &mut *addr_of_mut!(DKRT_EXT_GLIDE) }
}

#[cfg(test)]
mod tests;
