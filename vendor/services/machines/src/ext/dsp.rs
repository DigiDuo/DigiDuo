//! The DSP block of a track (stage S4, finding 184): every block, after the stock LFO pass of vector 191, the service fills core/dsp-link's input table with the
//! halfwords of the DSP block of each track whose sound plays a machine with a `DSP_MAP` record, from the record's sources: an extended row's modulated value
//! (`dks_ext_mod_value`), a stock mirror index of the block the stock pass just modulated (a parameter word's knob slot), the constant 0x4000 or 0; and, with the
//! tempo flag, the sequencer's tempo as an IEEE float BPM in word 22. core/dsp-link sends the changed halfwords in the next frame (the frame the stock values of
//! this block go out in) and the DSP writes them into `_dk_ext_param` (sdk/dsp/contract/dk_ext_param.inc).
use super::record::{self, DSP_TEMPO, SRC_CENTRE, SRC_STOCK};
use super::slab::MAX;
use core::ptr::{addr_of_mut, null_mut};
use dkrt_abi::core_api::CoreApi;
use dkrt_abi::mem::rd32;

pub const TRACKS: usize = 16;
/// Halfwords of a track's block in the table, and the two of the tempo word (word 22).
pub const HALFWORDS: usize = 48;
/// Word 21 (halfwords 42, 43): the machine type, which tells the DSP dispatch that the voice reads its values from the block, not from parameter words.
pub const TYPE_HW: usize = 42;
pub const TEMPO_HW: usize = 44;
/// The info table entry of core/dsp-link's input table and its first word ('DLX1').
pub const INFO_NAME: &str = "dsp_link_ext";
pub const MAGIC: u32 = 0x444c_5831;

/// core/dsp-link's input table (`DlExtIn` of runtime/platform/dsp-link/src/cf/dsp-link.c): the magic, the halfwords to send of each track (0: none), the halfwords.
/// The service writes the halfwords of a track, then its count; core/dsp-link reads both in the same interrupt, at the start of the next block.
#[repr(C)]
pub struct Out {
    magic: u32,
    count: [u8; TRACKS],
    val: [[u16; HALFWORDS]; TRACKS],
}

impl Out {
    /// An empty table, as core/dsp-link's boot leaves it (the crate's host tests).
    #[cfg(any(test, feature = "test-support"))]
    pub fn new_for_test() -> Out {
        Out {
            magic: MAGIC,
            count: [0; TRACKS],
            val: [[0; HALFWORDS]; TRACKS],
        }
    }

    /// The halfwords of a track (only the test reads them back).
    pub fn track(&self, t: usize) -> (&[u16], u8) {
        (&self.val[t], self.count[t])
    }

    /// Track `t` has no block this time. Stores only when the count changes: core/dsp-link's table is not the service's memory, and a track
    /// without a block (every track of a set without an FM machine) leaves it untouched (memaudit's write watch, finding 190).
    pub fn clear(&mut self, t: usize) {
        if t < TRACKS && self.count[t] != 0 {
            self.count[t] = 0;
        }
    }

    /// Refresh only the stock mirror entries in a previously filled block.
    /// An unrelated stock edit must not queue another DSP transfer.
    ///
    /// # Safety
    /// `map` is the same checked DSP_MAP body as the preceding fill.
    pub unsafe fn refresh_stock(&mut self, t: usize, map: *const u8, stock: impl Fn(u32) -> i32) {
        let (count, _, src) = record::dsp(map);
        let val = &mut self.val[t];
        let mut changed = false;
        for (k, v) in val.iter_mut().take(count.min(TYPE_HW)).enumerate() {
            let s = *src.add(k);
            if s & SRC_STOCK != 0 {
                let next = stock((s & !SRC_STOCK) as u32) as u16;
                if *v != next {
                    *v = next;
                    changed = true;
                }
            }
        }
        if changed {
            val[HALFWORDS - 1] = 1;
        }
    }

    /// Track `t`'s halfwords from the `DSP_MAP` body `map` of machine type `ty`: `ext(e)` is the modulated value of extended row e, `stock(j)` the block's value of stock mirror index j,
    /// `tempo` the sequencer's tempo (BPM x 120).
    ///
    /// # Safety
    /// `map` is a checked `DSP_MAP` body.
    pub unsafe fn fill(
        &mut self,
        t: usize,
        ty: u32,
        map: *const u8,
        mut ext: impl FnMut(u32) -> i32,
        mut stock: impl FnMut(u32) -> i32,
        tempo: u32,
    ) {
        if t >= TRACKS {
            return;
        }
        let (count, flags, src) = record::dsp(map);
        let count = count.min(TYPE_HW);
        let val = &mut self.val[t];
        for (k, v) in val.iter_mut().enumerate().take(count) {
            let s = *src.add(k);
            *v = if s == 0 {
                0
            } else if (s as usize) <= MAX {
                ext(s as u32 - 1) as u16
            } else if s == SRC_CENTRE {
                0x4000
            } else if s & SRC_STOCK != 0 {
                stock((s & !SRC_STOCK) as u32) as u16
            } else {
                0
            };
        }
        val[TYPE_HW] = ty as u16;
        val[TYPE_HW + 1] = 0;
        let mut n = TYPE_HW + 2;
        if flags & DSP_TEMPO != 0 {
            let f = tempo_bits(tempo);
            val[TEMPO_HW] = f as u16;
            val[TEMPO_HW + 1] = (f >> 16) as u16;
            n = TEMPO_HW + 2;
        }
        // The last word is local to each processor. In the CF copy the
        // last halfword requests a new scan. Only the first 46 can be sent.
        val[HALFWORDS - 1] = 1;
        self.count[t] = n as u8;
    }
}

/// The IEEE single nearest to `tempo / 120` (BPM x 120 to BPM, ties to even, as a float division gives it), in 32-bit integer arithmetic (no FPU, no libgcc call in
/// the audio interrupt); 0 for 0. `tempo` is at most 0xffff (the firmware clamps it to 0xe10 .. 0x8ca0).
pub fn tempo_bits(tempo: u32) -> u32 {
    let n = tempo.min(0xffff);
    if n == 0 {
        return 0;
    }
    // n / 120 = q 2^-s with 2^23 <= q < 2^24; n << s stays below 120 << 24 < 2^31
    let mut s = 0u32;
    while n << s < 120 << 23 {
        s += 1;
    }
    let x = n << s;
    let (mut q, r) = (x / 120, x % 120);
    if 2 * r > 120 || (2 * r == 120 && q & 1 != 0) {
        q += 1;
    }
    let mut e = 127 + 23 - s as i32;
    if q == 1 << 24 {
        q >>= 1;
        e += 1;
    }
    (e as u32) << 23 | (q & 0x7f_ffff)
}

static mut OUT: *mut Out = null_mut();

/// Find core/dsp-link's table in the image's info table (at `start`); without it (an image without the link) the pass writes nothing.
///
/// # Safety
/// The info table's entry is core/dsp-link's `DlExtIn` when its first word is the magic.
pub unsafe fn bind<C: CoreApi>(core: &C) {
    let t = core.info(dkneeds::keys::name_hash(INFO_NAME)) as *mut u8;
    *addr_of_mut!(OUT) = if !t.is_null() && rd32(t) == MAGIC {
        t as *mut Out
    } else {
        null_mut()
    };
}

/// The bound table, if any.
///
/// # Safety
/// One writer: the per-block pass in the audio interrupt.
pub unsafe fn out() -> Option<&'static mut Out> {
    let p = *addr_of_mut!(OUT);
    if p.is_null() {
        None
    } else {
        Some(&mut *p)
    }
}

#[cfg(test)]
mod tests;
