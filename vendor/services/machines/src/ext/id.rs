//! The storage id of an extended row (finding 174 §3.1, §4; finding 179): the byte a saved lock lane (and, from S3, a saved LFO or mod destination) holds for
//! extended mirror index `0x47 + e`. The stock pattern loader skips a lane whose id is `>= 0x4d` (`0x400dc60a`), so a stock image or a build without the machines
//! service drops these lanes without touching any other; every id is `< 0x80`, because the stock readers sign-extend the byte.
//!
//! The order is 174's: rows 0..23 take the 24 "stock-safe" destination ids first (a stock image that reads such an id as an LFO destination gets an index its LFO
//! skips), then the other ids in ascending order. The map is a bijection between `e` in `0..MAX` and the 51 ids `0x4d..0x7f`.
use super::slab::{FIRST, MAX};

/// The lowest and the highest storage id of an extended row.
pub const ID_FIRST: u8 = 0x4d;
pub const ID_LAST: u8 = 0x7f;

/// `ID[e]`: the storage id of extended row `e`.
pub const ID: [u8; MAX] = [
    // stock-safe destination ids (174 §3.1), rows 0..23
    77, 78, 80, 81, 83, 86, 87, 89, 90, 92, 95, 96, 98, 99, 101, 102, 104, 105, 107, 110, 111, 113,
    114, 116, // the rest, ascending
    79, 82, 84, 85, 88, 91, 93, 94, 97, 100, 103, 106, 108, 109, 112, 115, 117, 118, 119, 120, 121,
    122, 123, 124, 125, 126, 127,
];

/// The storage id of extended mirror index `x` (`0x47..0x79`).
pub fn of_index(x: u32) -> Option<u8> {
    let e = x.checked_sub(FIRST)? as usize;
    ID.get(e).copied()
}

// The project loader calls this for each lock lane and modulation slot,
// including empty ones. Derive the inverse once at compile time.
const MIRROR: [u8; MAX] = {
    let mut inverse = [0; MAX];
    let mut e = 0;
    while e < MAX {
        inverse[(ID[e] - ID_FIRST) as usize] = (FIRST + e as u32) as u8;
        e += 1;
    }
    inverse
};

/// The extended mirror index of storage id `id`, `None` for an id that is not an extended row's.
pub fn index_of(id: u8) -> Option<u32> {
    MIRROR
        .get(id.wrapping_sub(ID_FIRST) as usize)
        .copied()
        .map(u32::from)
}

#[cfg(test)]
mod tests;
