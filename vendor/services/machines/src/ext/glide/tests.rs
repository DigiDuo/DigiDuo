use super::*;
use std::vec::Vec;

/// The stock routine's EMAC arithmetic (fractional mode, truncation; the emulator's `mac_op` and `acc_to_reg`) in 64 bits: two products, each kept as
/// product[71:24], summed, ACC[39:8]. The DT2 routine run on the emulator's ColdFire core gave these results for 200,000 random (x, s) pairs (finding 186 §3).
fn emac(s: i32, x: i32) -> i32 {
    let p1 = (((0x03d7i64 << 16) * ((x as i16 as i64) << 16)) << 1) >> 24;
    let p2 = ((0x7c29_0000i64 * s as i64) << 1) >> 24;
    ((p1 + p2) >> 8) as u32 as i32
}

#[test]
fn the_32_bit_smoother_is_the_stock_emac_arithmetic() {
    let mut seed = 0x1234_5678_9abc_def0u64;
    let mut rnd = || {
        seed ^= seed << 13;
        seed ^= seed >> 7;
        seed ^= seed << 17;
        seed
    };
    for _ in 0..1_000_000 {
        let r = rnd();
        let x = (r & 0xffff) as i32;
        let s = (r >> 16) as i32 >> (r >> 60);
        assert_eq!(smooth(s, x), emac(s, x), "s {s:#x} x {x:#x}");
    }
    for s in [0, 1, -1, i32::MAX, i32::MIN, 0x7f00_0000, -0x8000_0000] {
        for x in [0, 1, 0x7f00, 0x7ffe, 0x8000, 0xffff] {
            assert_eq!(smooth(s, x), emac(s, x), "s {s:#x} x {x:#x}");
        }
    }
}

#[test]
fn a_step_glides_in_and_settles_on_the_value() {
    let mut g = Glide::new();
    let first = g.step(0, 3, 0x7f00);
    assert!(
        first > 0 && first < 0x0400,
        "about 3 % of the step in the first block: {first:#x}"
    );
    let mut v = first;
    let mut blocks = 1;
    while v != 0x7f00 && blocks < 2000 {
        v = g.step(0, 3, 0x7f00);
        blocks += 1;
    }
    assert_eq!(v, 0x7f00, "it settles on the value");
    assert!((200..800).contains(&blocks), "in {blocks} blocks");
    assert_eq!(
        g.step(1, 3, 0x100),
        0x0008,
        "another track has its own state"
    );
    assert_eq!(g.step(99, 3, 0x100), 0x100, "past the tracks: the value");
}

#[test]
fn the_shortcut_at_the_fixed_point_gives_the_full_arithmetic_s_values() {
    // a glide with the shortcut against the plain accumulator, through steps, holds and returns
    let mut g = Glide::new();
    let mut s = 0i32;
    let xs: Vec<i32> = (0..3000)
        .map(|i| [0x7f00, 0x100, 0x100, 0x4000, 0][(i / 600) % 5])
        .collect();
    for &x in &xs {
        s = smooth(s, x);
        assert_eq!(g.step(2, 7, x), out(s), "x {x:#x}");
    }
}

#[test]
fn a_jump_starts_on_the_value_and_the_glide_goes_on_from_there() {
    let mut g = Glide::new();
    for _ in 0..50 {
        g.step(0, 1, 0x1000);
    }
    g.jump(0, 1, 0x6000);
    assert_eq!(
        g.step(0, 1, 0x6000),
        0x6000,
        "a lock is on its value in its first block"
    );
    g.jump(0, 1, 0x1000);
    assert_eq!(
        g.step(0, 1, 0x1000),
        0x1000,
        "and the sound's value at its end"
    );
    let before = g.step(0, 1, 0x7f00);
    assert!(
        before > 0x1000 && before < 0x1400,
        "a turn glides: {before:#x}"
    );
    g.jump(99, 1, 0); // past the tracks: nothing
}

#[test]
fn reuse_requires_the_same_track_machine_tempo_and_exact_parameter_inputs() {
    let mut g = Glide::new();
    let mut slab = [0; SLAB_WORDS];
    let mut stock = [0; STOCK_WORDS];
    assert_eq!(g.refresh(0, 16, 14400, &slab, &stock), Refresh::Full);
    assert_eq!(g.refresh(0, 16, 14400, &slab, &stock), Refresh::None);
    assert_eq!(g.refresh(1, 16, 14400, &slab, &stock), Refresh::Full);
    for x in 0..SLAB_WORDS {
        slab[x] = 0x1234;
        assert_eq!(g.refresh(0, 16, 14400, &slab, &stock), Refresh::Full);
        assert_eq!(g.refresh(0, 16, 14400, &slab, &stock), Refresh::None);
    }
    for x in 0..STOCK_WORDS {
        stock[x] = 0xffff;
        assert_eq!(g.refresh(0, 16, 14400, &slab, &stock), Refresh::Stock);
    }
    assert_eq!(g.refresh(0, 16, 10800, &slab, &stock), Refresh::Full);
    assert_eq!(g.refresh(0, 17, 10800, &slab, &stock), Refresh::Full);
    g.invalidate(0);
    assert_eq!(g.refresh(0, 17, 10800, &slab, &stock), Refresh::Full);
    assert_eq!(g.refresh(0, 17, 10800, &slab, &stock), Refresh::None);
    g.jump(0, 0, 0x1240);
    assert_eq!(g.refresh(0, 17, 10800, &slab, &stock), Refresh::Full);
}

#[test]
fn reuse_never_truncates_a_glide_even_after_the_rounded_value_settles() {
    let mut g = Glide::new();
    let mut last = 0;
    let mut expected = 0;
    let mut hits = 0;
    for target in [0x7f00, -123, 0, -1, 0x4000] {
        let slab = [target as u16; SLAB_WORDS];
        for _ in 0..1200 {
            let next = smooth(expected, target);
            if g.refresh(3, 16, 14400, &slab, &[0; STOCK_WORDS]) == Refresh::None {
                assert_eq!(next, expected);
                hits += 1;
            } else {
                last = g.step(3, 8, target);
            }
            assert_eq!(last, out(next));
            expected = next;
        }
    }
    assert!(hits > 2000);
}
