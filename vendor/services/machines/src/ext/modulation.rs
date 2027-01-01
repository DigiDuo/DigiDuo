//! LFO and mod-source modulation of the extended rows (finding 182): what the stock per-block pass of vector 191 does for the 71 stock indexes, kept per track for
//! the rows `0x47..0x79`, which the stock code must not touch (its LFO skips a destination past `0x46`; its mod sources have no bound and would write the next
//! track's mirror).
//!
//! - **Mod sources** (`dks_ext_mods`, before the stock call `0x400d9508` at `0x4002e90c`): the per-block copy of each track's mod config (block `+0x998 + 0x9a t`,
//!   rebuilt by `0x400d9406` every block) holds six sources (velocity, the four mod sources, key tracking) of four `(depth, destination)` entries. An entry whose
//!   destination is past `0x46` is taken out of the copy (depth and destination 0, which the stock code applies to nothing), and for an extended row its offset is
//!   kept here, computed as the stock helper `0x400d94b8` (and the key tracking loop) would move a value at the centre `0x4000`.
//! - **LFOs** (`dks_ext_lfo`, at the destination bound `0x401398be` of the LFO pass `0x4013961e`): every LFO of every track records its destination when it is an
//!   extended row, with the contribution the stock code computes on the EMAC (`mac.l` of `(depth - 0x4000) * 2` and the LFO value in fractional mode, MACSR 0x20 in
//!   vector 191): `lfo_contribution`, computed here in 32-bit arithmetic.
//! - **The modulated value** (`value`): the value in effect (`dks_ext_value`: a lock, a turn, the sound's) plus the mod-source offsets (saturated to `0..0x7fff`)
//!   and the LFO contributions (clamped to `0..0x7f00` when an LFO names the row), for a row with the `MOD` flag only: the Digitone II's stock pass, which clamps
//!   to `0..0x7f00` and not to the row's range (finding 186 §3; **[C]** to 182 and 174 §3.5).
//!
//! One static (`DKRT_EXT_MOD`), written by the two hooks in the audio interrupt once per block and read by the per-block DSP pass of S4 in the same interrupt.
use super::lanes::TRACKS;
use super::slab::{FIRST, MAX};
use super::table::Row;
use core::ptr::addr_of_mut;

/// LFOs of a track, mod sources of a track, entries of a source.
pub const LFOS: usize = 3;
pub const SOURCES: usize = 6;
pub const ENTRIES: usize = 4;
/// The key tracking source (the sixth): its product is doubled four times with saturation.
pub const KEY: usize = 5;
/// The per-block mod config of track t in the block: `CONFIG_OFF + CONFIG_STRIDE t`, sources of `SOURCE_BYTES` (entries of 4 bytes: depth, destination).
pub const CONFIG_OFF: usize = 0x998;
pub const CONFIG_STRIDE: usize = 0x9a;
pub const SOURCE_BYTES: usize = 16;
/// The highest stock destination.
const STOCK_LAST: u32 = 0x46;

/// The LFO contribution of the stock pass: `(depth - 0x4000) * 2` times the LFO value as an EMAC fractional `mac.l` (the 64-bit product shifted left by one, its
/// high word), then `movclr.l`.
pub fn lfo_contribution(depth: i32, value: i32) -> i32 {
    // `(d * value) >> 31` without a 64-bit multiply (no libgcc call in the audio interrupt): with `value = hi << 16 | lo`,
    // `(d * hi + ((d * lo) >> 16)) >> 15`; d is at most 17 bits, so both products fit 32 bits
    let d = (depth.clamp(-0x8000, 0x7fff) - 0x4000) * 2;
    let (hi, lo) = (value >> 16, value & 0xffff);
    (d * hi + ((d * lo) >> 16)) >> 15
}

/// The product of a source value and a depth as the stock `msac.w` takes it off the accumulator (EMAC fractional: `(src * depth) << 1`).
pub fn product(src: i16, depth: i16) -> i32 {
    (src as i32 * depth as i32).wrapping_shl(1)
}

/// A value `v` (`0..0xffff`) after one entry, as the stock code computes it from the accumulator `acc` (the negated product): the key tracking source doubles
/// `acc` four times with saturation first; then `(v - 0x4000) << 16 - acc`, saturated, doubled with saturation and halved, back around `0x4000`.
pub fn stock_apply(v: i32, acc: i32, key: bool) -> i32 {
    let mut a = acc;
    if key {
        for _ in 0..4 {
            a = a.saturating_add(a);
        }
    }
    let x = ((v as u32 & 0xffff) << 16).wrapping_sub(0x4000_0000) as i32;
    let d = x.saturating_sub(a);
    let d = d.saturating_add(d) >> 1;
    ((d as u32).wrapping_add(0x4000_0000) >> 16) as i32
}

/// The offset one entry gives a value at the centre.
pub fn offset(src: i16, depth: i16, key: bool) -> i32 {
    stock_apply(0x4000, product(src, depth).wrapping_neg(), key) - 0x4000
}

#[inline(always)]
unsafe fn be16(p: *const u8) -> i16 {
    #[cfg(target_arch = "m68k")]
    {
        *p.cast::<i16>()
    }
    #[cfg(not(target_arch = "m68k"))]
    i16::from_be_bytes([*p, *p.add(1)])
}

#[inline(always)]
unsafe fn clear_entry(p: *mut u8) {
    #[cfg(target_arch = "m68k")]
    {
        *p.cast::<i16>() = 0;
        *p.add(2).cast::<i16>() = 0;
    }
    #[cfg(not(target_arch = "m68k"))]
    core::ptr::write_bytes(p, 0, 4);
}

/// Per track: the extended destination of each LFO (0: none) and its contribution, and the mod-source offset of each row.
#[repr(C)]
pub struct Modulation {
    lfo_x: [[u8; LFOS]; TRACKS],
    lfo_v: [[i32; LFOS]; TRACKS],
    offset: [[i16; MAX]; TRACKS],
    /// per track: a mod-source offset of this block is not zero (after the three fields the device tests read)
    offsets: [bool; TRACKS],
}

impl Modulation {
    pub const fn new() -> Modulation {
        Modulation {
            lfo_x: [[0; LFOS]; TRACKS],
            lfo_v: [[0; LFOS]; TRACKS],
            offset: [[0; MAX]; TRACKS],
            offsets: [false; TRACKS],
        }
    }

    /// Whether anything modulates an extended row of `track` this block (an LFO names one, or a mod-source offset is not zero): the block pass skips
    /// `value` for a track without (finding 186 §3, the cost of the pass).
    pub fn active(&self, track: usize) -> bool {
        track < TRACKS && (self.offsets[track] || self.lfo_x[track].iter().any(|&x| x != 0))
    }

    fn extended(x: u32) -> bool {
        x.wrapping_sub(FIRST) < MAX as u32
    }

    /// LFO `lfo` of `track` has destination `x` and contribution `v` this block (any destination: a stock one forgets the slot).
    pub fn set_lfo(&mut self, track: u32, lfo: u32, x: u32, v: i32) {
        let (t, l) = (track as usize, lfo as usize);
        if t >= TRACKS || l >= LFOS {
            return;
        }
        if Self::extended(x) {
            self.lfo_v[t][l] = v;
            self.lfo_x[t][l] = x as u8;
        } else {
            self.lfo_x[t][l] = 0;
        }
    }

    /// The mod config of `track` for this block (`cfg`: `SOURCES` sources of `ENTRIES` big-endian `(depth, destination)` halfword pairs) with the source values
    /// `src` (velocity, the four sources, key tracking): every entry past the stock destinations leaves the config (depth and destination 0). Only sources that
    /// contribute to an extended row are read, once each.
    ///
    /// # Safety
    /// `cfg` holds `SOURCES * SOURCE_BYTES` writable bytes, on a halfword boundary on ColdFire.
    pub unsafe fn take(&mut self, track: u32, cfg: *mut u8, mut src: impl FnMut(usize) -> i16) {
        let t = track as usize;
        let Some(off) = self.offset.get_mut(t) else {
            return;
        };
        // Most tracks have only stock destinations. The assembly check
        // reads all 24 destination words, even entries with zero depth.
        // A previous offset still has to be cleared on transition.
        #[cfg(target_arch = "m68k")]
        if !self.offsets[t] {
            extern "C" {
                fn mf_mods_are_stock(cfg: *const u8) -> u32;
            }
            if mf_mods_are_stock(cfg) != 0 {
                return;
            }
        }
        // cleared only when the last block set one (the pass runs for 16 tracks every block)
        if self.offsets[t] {
            *off = [0; MAX];
        }
        let mut any = false;
        for s in 0..SOURCES {
            let mut value = None;
            for i in 0..ENTRIES {
                let p = cfg.add(SOURCE_BYTES * s + 4 * i);
                let dest = be16(p.add(2)) as u32;
                if dest <= STOCK_LAST {
                    continue;
                }
                if Self::extended(dest) {
                    any = true;
                    let e = (dest - FIRST) as usize;
                    let v = *value.get_or_insert_with(|| src(s));
                    let sum = off[e] as i32 + offset(v, be16(p), s == KEY);
                    off[e] = sum.clamp(i16::MIN as i32, i16::MAX as i32) as i16;
                }
                clear_entry(p);
            }
        }
        self.offsets[t] = any;
    }

    /// The modulation of row `e` of `track` this block: its LFO contributions and mod-source offset.
    pub fn sum(&self, track: u32, e: usize) -> i32 {
        let t = track as usize;
        if t >= TRACKS || e >= MAX {
            return 0;
        }
        let x = (FIRST as usize + e) as u8;
        let mut sum = self.offset[t][e] as i32;
        for l in 0..LFOS {
            if self.lfo_x[t][l] == x {
                sum = sum.saturating_add(self.lfo_v[t][l]);
            }
        }
        sum
    }

    /// The modulated value of row `e` (`row`, `None` for a row the track's machine lacks) of `track` whose value in effect is `base`, as the Digitone II's
    /// stock pass gives it (finding 186 §3, DN2 1.12 frame words): the mod-source offsets saturate to `0..0x7fff` (the helper `0x400d94b8`), then an LFO on the
    /// row adds its contributions and clamps to `0..0x7f00`, not to the row's range (HARM, ALGO and COFF leave their rows under an LFO on the DN2 too); a row
    /// nothing modulates keeps its value, a row without `MOD` is never moved.
    pub fn value(&self, track: u32, e: usize, base: i32, row: Option<&Row>) -> i32 {
        let t = track as usize;
        match row {
            Some(r) if r.ctl().is_mod() && t < TRACKS && e < MAX => {
                let mut v = base;
                let off = self.offset[t][e] as i32;
                if off != 0 {
                    v = (v + off).clamp(0, 0x7fff);
                }
                let x = (FIRST as usize + e) as u8;
                if self.lfo_x[t].contains(&x) {
                    v = v.saturating_add(self.sum(track, e) - off).clamp(0, 0x7f00);
                }
                v
            }
            Some(r) => r.clamp(base),
            None => base,
        }
    }
}

impl Default for Modulation {
    fn default() -> Self {
        Self::new()
    }
}

#[no_mangle]
pub static mut DKRT_EXT_MOD: Modulation = Modulation::new();

/// The modulation state (written by the two hooks in the audio interrupt, read there).
pub fn modulation() -> &'static mut Modulation {
    // SAFETY: the audio interrupt is the only writer and the only reader that must see a whole block (S4); others read words.
    unsafe { &mut *addr_of_mut!(DKRT_EXT_MOD) }
}

#[cfg(test)]
mod tests;
