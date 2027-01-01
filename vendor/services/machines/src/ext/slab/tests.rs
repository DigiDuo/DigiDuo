use super::*;
use crate::ext::format::Format;
use std::vec::Vec;

fn rows() -> Vec<Row> {
    std::vec![
        Row::new(0, 0x700, 0, Format::default(), 0xff),
        Row::new(0, 0x7f00, 0x2000, Format::default(), 0xff),
        Row::new(-0x100, 0x100, 0x40, Format::default(), 0xff),
        Row::new(0, 720, 120, Format::default(), 0xff),
        Row::new(0, 0x7ffe, 0x4000, Format::default(), 0xff),
    ]
}

/// A sound object with room for the slice table, filled with `fill`.
fn sound(fill: u8) -> Vec<u8> {
    std::vec![fill; OFFSET + ENTRIES * ENTRY]
}

fn word(s: &[u8], entry: usize, w: usize) -> u32 {
    let at = OFFSET + entry * ENTRY + 4 * w;
    u32::from_be_bytes(s[at..at + 4].try_into().unwrap())
}

#[test]
fn a_slab_without_a_header_reads_the_defaults_and_writes_nothing() {
    let mut s = sound(0x5a);
    let before = s.clone();
    let slab = unsafe { Slab::of_sound(s.as_mut_ptr()) };
    let r = rows();
    let got: Vec<i32> = (0..r.len())
        .map(|e| unsafe { slab.get(18, &r, e) })
        .collect();
    assert_eq!(got, std::vec![0, 0x2000, 0x40, 120, 0x4000]);
    assert_eq!(unsafe { slab.get(18, &r, 9) }, 0, "past the rows");
    assert_eq!(s, before);
}

#[test]
fn the_first_write_makes_the_header_and_the_defaults_then_the_value() {
    let mut s = sound(0xa5);
    let slab = unsafe { Slab::of_sound(s.as_mut_ptr()) };
    let r = rows();
    unsafe { slab.set(18, &r, 3, 300) };
    assert_eq!(word(&s, 0, 0), MAGIC);
    assert_eq!(word(&s, 0, 1), 18 << 24 | 5 << 16 | VERSION);
    assert_eq!(word(&s, 0, 2), MAGIC);
    let got: Vec<i32> = (0..r.len())
        .map(|e| unsafe { slab.get(18, &r, e) })
        .collect();
    assert_eq!(got, std::vec![0, 0x2000, 0x40, 300, 0x4000]);
    // past the values, every entry is zero (no stale slice)
    assert!(s[OFFSET + 3 * ENTRY..].iter().all(|&b| b == 0));
}

#[test]
fn every_entry_keeps_word_2_equal_to_word_0_so_the_stock_loader_keeps_it() {
    let mut s = sound(0);
    let slab = unsafe { Slab::of_sound(s.as_mut_ptr()) };
    let r = rows();
    for (e, v) in [(0, 0x600), (1, 0x7f00), (2, -0x100), (3, 2), (4, 0x7ffe)] {
        unsafe { slab.set(18, &r, e, v) };
    }
    for entry in 0..ENTRIES {
        assert_eq!(word(&s, entry, 2), word(&s, entry, 0), "entry {entry}");
    }
    // the stock loader (finding 174 §1.1): word 2 := loop when loop <= end - 0x90 && start < loop, else start
    let mut loaded = s.clone();
    for entry in 0..ENTRIES {
        let (start, end, lp) = (word(&s, entry, 0), word(&s, entry, 1), word(&s, entry, 2));
        let keep = lp <= end.wrapping_sub(0x90) && start < lp;
        let at = OFFSET + entry * ENTRY + 8;
        loaded[at..at + 4].copy_from_slice(&(if keep { lp } else { start }).to_be_bytes());
    }
    assert_eq!(
        loaded, s,
        "a round trip through the stock loader changes nothing"
    );
}

#[test]
fn a_write_clamps_to_the_rows_range_and_values_are_signed_halves() {
    let mut s = sound(0);
    let slab = unsafe { Slab::of_sound(s.as_mut_ptr()) };
    let r = rows();
    unsafe {
        slab.set(18, &r, 0, 0x7000);
        slab.set(18, &r, 2, -0x7000);
        slab.set(18, &r, 4, 0x8000);
    }
    assert_eq!(unsafe { slab.get(18, &r, 0) }, 0x700);
    assert_eq!(unsafe { slab.get(18, &r, 2) }, -0x100);
    assert_eq!(unsafe { slab.get(18, &r, 4) }, 0x7ffe);
    // a row number past the rows writes nothing
    let before = s.clone();
    unsafe { Slab::of_sound(s.as_mut_ptr()).set(18, &r, 7, 1) };
    assert_eq!(s, before);
}

#[test]
fn a_slab_of_another_type_reads_as_defaults_and_is_made_anew_at_the_first_write() {
    let mut s = sound(0);
    let slab = unsafe { Slab::of_sound(s.as_mut_ptr()) };
    let r = rows();
    unsafe { slab.set(18, &r, 1, 0x100) };
    assert!(unsafe { slab.holds(18) });
    assert!(!unsafe { slab.holds(19) });
    assert_eq!(
        unsafe { slab.get(19, &r, 1) },
        0x2000,
        "type 19 sees its default"
    );
    unsafe { slab.set(19, &r, 0, 0x300) };
    assert_eq!(
        unsafe { slab.get(19, &r, 1) },
        0x2000,
        "made with the defaults"
    );
    assert_eq!(unsafe { slab.get(19, &r, 0) }, 0x300);
    assert_eq!(
        unsafe { slab.get(18, &r, 1) },
        0x2000,
        "type 18 lost its slab"
    );
}

#[test]
fn fifty_one_values_fit_in_thirteen_entries_after_the_header() {
    let r: Vec<Row> = (0..MAX)
        .map(|e| Row::new(-0x8000, 0x7fff, e as i32, Format::default(), 0xff))
        .collect();
    let mut s = sound(0);
    let slab = unsafe { Slab::of_sound(s.as_mut_ptr()) };
    unsafe { slab.set(20, &r, MAX - 1, -1) };
    for e in 0..MAX - 1 {
        assert_eq!(unsafe { slab.get(20, &r, e) }, e as i32);
    }
    assert_eq!(unsafe { slab.get(20, &r, MAX - 1) }, -1);
    assert!(
        s[OFFSET + 14 * ENTRY..].iter().all(|&b| b == 0),
        "entries 14 and up stay empty"
    );
    assert_eq!(FIRST as usize + MAX - 1, 0x79);
}

#[test]
fn a_machine_change_to_a_type_with_rows_starts_from_its_defaults() {
    let mut s = sound(0);
    let slab = unsafe { Slab::of_sound(s.as_mut_ptr()) };
    let r = rows();
    unsafe {
        slab.set(18, &r, 1, 0x100);
        slab.retype(18, &r);
    }
    assert_eq!(
        unsafe { slab.get(18, &r, 1) },
        0x2000,
        "the old value is gone"
    );
    assert!(unsafe { slab.holds(18) }, "and the header is written");
}

#[test]
fn a_machine_change_to_a_type_without_rows_clears_a_slab_as_the_stock_clear_does() {
    let mut s = sound(0);
    s[OFFSET - 4..OFFSET].copy_from_slice(&13u32.to_be_bytes()); // the count the stock loader made of a slab
    let slab = unsafe { Slab::of_sound(s.as_mut_ptr()) };
    unsafe {
        slab.set(18, &rows(), 1, 0x100);
        slab.retype(6, &[]);
    }
    assert!(
        s[OFFSET - 4..].iter().all(|&b| b == 0),
        "entries and slice count zero"
    );
}

#[test]
fn a_machine_change_leaves_real_slices_alone() {
    let mut s = sound(0x11);
    let before = s.clone();
    unsafe { Slab::of_sound(s.as_mut_ptr()).retype(6, &[]) };
    assert_eq!(s, before);
}
