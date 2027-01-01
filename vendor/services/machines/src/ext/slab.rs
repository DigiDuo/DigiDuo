//! The slab: the values of a sound's extended parameter rows (mirror indexes `0x47..0x79`), kept in the sound's slice table (`Sound + 0x140`, 64 entries of 12 bytes:
//! start, end, loop), which a machine of the extended kind does not use and which the stock code saves, loads and copies with every sound (finding 174 §1.1, §3.2).
//!
//! Layout: entry 0 is the header, word 0 `'DKX1'`, word 1 `type << 24 | count << 16 | VERSION`; entries 1 and up hold four s16 values each, value `e` in entry
//! `1 + e / 4`, word `(e % 4) / 2`, the high half for an even `e`. Word 2 of every entry equals its word 0: the stock loader keeps word 2 only when it lies inside the
//! entry (`loop <= end - 0x90 && start < loop`), else it writes word 0 there, so an entry with word 2 = word 0 survives a save and a load unchanged.
//!
//! A slab whose header does not name the sound's type (a new sound, another machine's values, real slices) reads as the rows' defaults; the first write makes the header and
//! writes every default first. Nothing else writes the table.
use super::table::Row;

/// The stock slice table of a sound: its offset in the `Sound` object, the entries and the bytes of one entry.
pub const OFFSET: usize = 0x140;
pub const ENTRIES: usize = 64;
pub const ENTRY: usize = 12;
/// The first extended mirror index and the most extended rows of one machine (`0x47..0x79`).
pub const FIRST: u32 = 0x47;
pub const MAX: usize = 51;
/// The header's magic `'DKX1'` and the layout version.
pub const MAGIC: u32 = 0x444b_5831;
pub const VERSION: u32 = 1;

/// The slice table of one sound: `base` is its first byte (`Sound + OFFSET`), `ENTRIES * ENTRY` bytes.
pub struct Slab {
    base: *mut u8,
}

impl Slab {
    /// The slab of the sound at `sound`.
    ///
    /// # Safety
    /// `sound` points at a firmware `Sound` object (at least `OFFSET + ENTRIES * ENTRY` bytes).
    pub unsafe fn of_sound(sound: *mut u8) -> Slab {
        Slab {
            base: sound.add(OFFSET),
        }
    }

    unsafe fn word(&self, entry: usize, w: usize) -> u32 {
        dkrt_abi::mem::rd32(self.base.add(entry * ENTRY + 4 * w))
    }

    unsafe fn set_word(&self, entry: usize, w: usize, v: u32) {
        dkrt_abi::mem::wr32(self.base.add(entry * ENTRY + 4 * w), v);
    }

    /// Whether the header names machine type `ty`.
    pub unsafe fn holds(&self, ty: u32) -> bool {
        self.word(0, 0) == MAGIC
            && self.word(0, 2) == MAGIC
            && self.word(0, 1) >> 24 == ty & 0xff
            && self.word(0, 1) & 0xffff == VERSION
    }

    /// Value `e` as it is stored, without the header check (the block pass checks `holds` once a track: finding 186 §3).
    pub unsafe fn stored(&self, e: usize) -> i32 {
        self.raw(e)
    }

    /// Value `e` as it is stored (no header check).
    unsafe fn raw(&self, e: usize) -> i32 {
        let word = self.word(1 + e / 4, (e % 4) / 2);
        let half = if e % 2 == 0 {
            word >> 16
        } else {
            word & 0xffff
        };
        half as u16 as i16 as i32
    }

    unsafe fn put(&self, e: usize, v: i32) {
        let (entry, w) = (1 + e / 4, (e % 4) / 2);
        let word = self.word(entry, w);
        let half = v as u16 as u32;
        let word = if e % 2 == 0 {
            (word & 0xffff) | half << 16
        } else {
            (word & 0xffff_0000) | half
        };
        self.set_word(entry, w, word);
        if w == 0 {
            self.set_word(entry, 2, word);
        }
    }

    /// Value `e` of a sound of type `ty` whose rows are `rows`: the stored value when the header names `ty`, else the row's default; 0 past the rows.
    pub unsafe fn get(&self, ty: u32, rows: &[Row], e: usize) -> i32 {
        let Some(row) = rows.get(e) else {
            return 0;
        };
        if self.holds(ty) {
            self.raw(e)
        } else {
            row.def()
        }
    }

    /// Set value `e`, clamped to its row's range. A slab that does not hold `ty` is made first: the header and every row's default, the other entries zero.
    pub unsafe fn set(&self, ty: u32, rows: &[Row], e: usize, v: i32) {
        let Some(row) = rows.get(e) else {
            return;
        };
        if !self.holds(ty) {
            self.init(ty, rows);
        }
        self.put(e, row.clamp(v));
    }

    /// Whether the table holds a slab, of any machine.
    pub unsafe fn is_slab(&self) -> bool {
        self.word(0, 0) == MAGIC && self.word(0, 2) == MAGIC
    }

    /// The stock "no slices", as the stock clear `0x40050f98` leaves it: every entry and the slice count (the word before the table, `Sound + 0x13c`) zero.
    pub unsafe fn clear(&self) {
        core::ptr::write_bytes(self.base, 0, ENTRIES * ENTRY);
        dkrt_abi::mem::wr32(self.base.sub(4), 0);
    }

    /// The sound's machine became type `ty` with the extended rows `rows` (finding 179, the machine change): a type with rows starts from the rows' defaults, as the
    /// stock rows of a new machine do; for a type without rows a slab of the old machine is cleared, so a MANUAL SLICE sound never plays it as slices. Real slices
    /// (no slab) are left alone.
    pub unsafe fn retype(&self, ty: u32, rows: &[Row]) {
        if !rows.is_empty() {
            self.init(ty, rows);
        } else if self.is_slab() {
            self.clear();
        }
    }

    /// The header for type `ty` and the defaults of `rows`; every other entry zero. The header goes in last, its closing magic word the very last: the block pass in
    /// the audio interrupt reads the slab only once it `holds` the type, so it never sees the zeros before the defaults (finding 188 L1).
    pub unsafe fn init(&self, ty: u32, rows: &[Row]) {
        core::ptr::write_bytes(self.base, 0, ENTRIES * ENTRY);
        let count = rows.len().min(MAX) as u32;
        for (e, row) in rows.iter().enumerate().take(MAX) {
            self.put(e, row.def());
        }
        use core::sync::atomic::{compiler_fence, Ordering::SeqCst};
        compiler_fence(SeqCst);
        self.set_word(0, 1, (ty & 0xff) << 24 | count << 16 | VERSION);
        self.set_word(0, 0, MAGIC);
        compiler_fence(SeqCst);
        self.set_word(0, 2, MAGIC);
    }
}

#[cfg(test)]
mod tests;
