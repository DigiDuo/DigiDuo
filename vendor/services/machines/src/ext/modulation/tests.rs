use super::*;
use crate::ext::ctl::{Ctl, MOD};
use crate::ext::format::{class, Format};
use crate::ext::table::NO_LIST;
use std::vec::Vec;

fn row(min: i32, max: i32, ctl: u32) -> Row {
    Row::new(min, max, min, Format::new(class::INT, 0, 0), NO_LIST).with_ctl(Ctl::new(ctl))
}

/// The stock helper 0x400d94b8 on one value, step by step as its instructions (finding 182 §2): the reference the closed forms are checked against.
fn helper(v: u16, src: i16, depth: i16) -> u16 {
    let acc = 0i32.wrapping_sub(((src as i32) * (depth as i32)).wrapping_shl(1)); // msac.w, movclr
    let d4 = ((v as u32) << 16).wrapping_sub(0x4000_0000) as i32; // mvz.w, swap, subi
    let d4 = d4
        .checked_sub(acc)
        .unwrap_or(if acc < 0 { i32::MAX } else { i32::MIN }); // sub.l, sats.l
    let d4 = d4
        .checked_add(d4)
        .unwrap_or(if d4 < 0 { i32::MIN } else { i32::MAX }); // add.l, sats.l
    let d4 = (d4 >> 1).wrapping_add(0x4000_0000); // asr.l #1, addi
    (d4 as u32 >> 16) as u16 // swap, move.w
}

#[test]
fn the_closed_form_is_the_stock_helper_on_values_depths_and_sources() {
    for &v in &[0u16, 0x100, 0x2000, 0x4000, 0x6000, 0x7f00, 0x7fff] {
        for &src in &[0i16, 0x7f00, 0x4000, -0x3c00, 0x7fff, -0x8000] {
            for &depth in &[0i16, 0x100, -0x100, 0x4000, 0x7fff, -0x8000] {
                assert_eq!(
                    stock_apply(v as i32, product(src, depth).wrapping_neg(), false),
                    helper(v, src, depth) as i32,
                    "v {v:#x} src {src:#x} depth {depth:#x}"
                );
            }
        }
    }
}

#[test]
fn offsets_follow_the_product_and_key_tracking_is_sixteen_times_with_saturation() {
    // a full source at half depth: (0x7f00 * 0x4000 * 2) >> 16 = 0x3f80
    assert_eq!(offset(0x7f00, 0x4000, false), 0x3f80);
    assert_eq!(offset(0x7f00, -0x4000, false), -0x3f80);
    assert_eq!(offset(0, 0x7fff, false), 0);
    // key tracking: an octave above C4 (0x0c00) at depth 0x100: 0x0c00 * 0x100 * 2 * 16 >> 16 = 0x180
    assert_eq!(offset(0x0c00, 0x100, true), 0x180);
    // saturates at the ends of the value
    assert_eq!(offset(0x7fff, 0x7fff, true), 0x3fff);
    assert_eq!(offset(-0x8000, 0x7fff, true), -0x4000);
}

/// A config of six sources with the given (source, entry, depth, destination) entries.
fn config(entries: &[(usize, usize, i16, i16)]) -> [u8; SOURCES * SOURCE_BYTES] {
    let mut c = [0u8; SOURCES * SOURCE_BYTES];
    for &(s, i, depth, dest) in entries {
        let p = SOURCE_BYTES * s + 4 * i;
        c[p..p + 2].copy_from_slice(&depth.to_be_bytes());
        c[p + 2..p + 4].copy_from_slice(&dest.to_be_bytes());
    }
    c
}

#[test]
fn extended_destinations_leave_the_config_and_their_offsets_sum_per_row() {
    let mut m = Modulation::new();
    // velocity and source 2 on row 3 (0x4a), key tracking on row 0, a stock entry on index 25, a destination past the rows (0x7a)
    let mut c = config(&[
        (0, 0, 0x4000, 0x4a),
        (0, 1, 0, 0x4a),
        (2, 3, 0x2000, 0x4a),
        (KEY, 1, 0x100, 0x47),
        (1, 0, 0x7000, 25),
        (4, 2, 0x7000, 0x7a),
    ]);
    let src = [0x7f00, 0, 0x4000, 0, 0, 0x0c00];
    let mut reads = Vec::new();
    unsafe {
        m.take(2, c.as_mut_ptr(), |s| {
            reads.push(s);
            src[s]
        })
    };
    assert_eq!(reads, [0, 2, KEY]);
    assert_eq!(m.sum(2, 3), 0x3f80 + offset(0x4000, 0x2000, false));
    assert_eq!(m.sum(2, 0), 0x180);
    assert_eq!(m.sum(1, 3), 0, "another track");
    // the stock entry stays, the others are zero
    assert_eq!(c, config(&[(1, 0, 0x7000, 25)]));
    // the next block starts again
    let mut c = config(&[]);
    unsafe { m.take(2, c.as_mut_ptr(), |_| panic!("no extended destination")) };
    assert_eq!(m.sum(2, 3), 0);
}

#[test]
fn lfos_add_to_their_row_until_they_name_another_destination() {
    let mut m = Modulation::new();
    m.set_lfo(0, 0, 0x4a, 0x1000);
    m.set_lfo(0, 2, 0x4a, -0x300);
    m.set_lfo(0, 1, 0x47, 0x50);
    assert_eq!(m.sum(0, 3), 0x1000 - 0x300);
    assert_eq!(m.sum(0, 0), 0x50);
    m.set_lfo(0, 0, 25, 0x1000); // LFO 1 to a stock row
    assert_eq!(m.sum(0, 3), -0x300);
    m.set_lfo(16, 0, 0x4a, 1); // past the tracks: ignored
    m.set_lfo(0, 3, 0x4a, 1); // past the LFOs: ignored
    assert_eq!(m.sum(0, 3), -0x300);
}

#[test]
fn an_lfo_clamps_to_0_7f00_not_to_the_row_as_the_digitone_ii_does() {
    let mut m = Modulation::new();
    let algo = row(0, 0x700, MOD);
    assert_eq!(
        m.value(5, 0, 0x700, Some(&algo)),
        0x700,
        "nothing modulates it"
    );
    m.set_lfo(5, 0, 0x47, 0x3000);
    assert_eq!(
        m.value(5, 0, 0x200, Some(&algo)),
        0x3200,
        "past the row, as the DN2's frame word of ALGO"
    );
    m.set_lfo(5, 0, 0x47, 0x7e00);
    assert_eq!(
        m.value(5, 0, 0x200, Some(&algo)),
        0x7f00,
        "clamped to 0x7f00"
    );
    m.set_lfo(5, 0, 0x47, -0x3000);
    assert_eq!(m.value(5, 0, 0x200, Some(&algo)), 0);
    // COFF (0..0x7ffe) at its maximum: unmodulated it stays 0x7ffe, a small LFO gives 0x7f00 (the DN2's frame word)
    let coff = row(0, 0x7ffe, MOD);
    assert_eq!(m.value(5, 1, 0x7ffe, Some(&coff)), 0x7ffe);
    m.set_lfo(5, 1, 0x48, 0x10);
    assert_eq!(m.value(5, 1, 0x7ffe, Some(&coff)), 0x7f00);
    let fixed = row(0, 0x7f00, 0);
    m.set_lfo(5, 2, 0x49, 0x1000);
    assert_eq!(
        m.value(5, 2, 0x200, Some(&fixed)),
        0x200,
        "a row without MOD"
    );
    assert_eq!(m.value(5, 0, 0x200, None), 0x200);
}

#[test]
fn the_lfo_contribution_is_the_fractional_product_of_the_doubled_depth_and_the_lfo() {
    assert_eq!(lfo_contribution(0x4000, i32::MIN), 0, "depth at the centre");
    // full depth (0x7f00: 0x7e00 after the doubling) and an LFO at its ends
    assert_eq!(lfo_contribution(0x7f00, i32::MIN), -0x7e00);
    assert_eq!(lfo_contribution(0x7f00, i32::MAX), 0x7dff);
    assert_eq!(lfo_contribution(0, i32::MAX), -0x8000, "negative depth");
    assert_eq!(
        lfo_contribution(0x7f00, 0x4000_0000),
        0x3f00,
        "half the LFO"
    );
}

#[test]
fn the_lfo_contribution_without_a_wide_multiply_is_the_wide_product() {
    let wide = |depth: i32, v: i32| (((depth - 0x4000) * 2) as i64 * v as i64 >> 31) as i32;
    for depth in [0, 1, 0x3fff, 0x4000, 0x4001, 0x6000, 0x7f00, 0x7fff] {
        for v in [
            i32::MIN,
            -0x7654_3211,
            -1,
            0,
            1,
            0x1234_5678,
            0x7fff_0000,
            i32::MAX,
        ] {
            assert_eq!(
                lfo_contribution(depth, v),
                wide(depth, v),
                "depth {depth:#x} v {v:#x}"
            );
        }
    }
}

#[test]
fn a_track_is_active_while_an_lfo_names_an_extended_row_or_an_offset_is_set() {
    let mut m = Modulation::new();
    assert!(!m.active(2));
    m.set_lfo(2, 1, 0x50, 0x100);
    assert!(m.active(2));
    m.set_lfo(2, 1, 0x10, 0); // back on a stock row
    assert!(!m.active(2));
    let mut cfg = [0u8; SOURCES * SOURCE_BYTES];
    cfg[2..4].copy_from_slice(&0x49u16.to_be_bytes()); // velocity, entry 0: row 2
    cfg[0..2].copy_from_slice(&0x2000u16.to_be_bytes());
    unsafe { m.take(2, cfg.as_mut_ptr(), |s| [0x4000, 0, 0, 0, 0, 0][s]) };
    assert!(m.active(2), "a velocity offset");
    assert!(!m.active(3) && !m.active(99));
}
