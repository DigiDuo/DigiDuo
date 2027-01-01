use super::*;
use std::vec::Vec;

/// A lane block as the stock loader leaves an empty pattern: every lane free and without locks, the counts zero.
fn block() -> Vec<u8> {
    let mut b = std::vec![0u8; COUNTS + TRACKS * STEPS];
    for i in 0..LANES {
        b[i * LANE] = 0xff;
        b[i * LANE + 1] = 0xff;
        for s in 0..STEPS {
            b[i * LANE + 2 + 2 * s] = 0xff;
            b[i * LANE + 3 + 2 * s] = 0xff;
        }
    }
    b
}

fn count(b: &[u8], track: usize, step: usize) -> u8 {
    b[COUNTS + track * STEPS + step]
}

/// A stock lane: index `x` of `track`, lock `v` at `step`.
fn stock_lane(b: &mut [u8], i: usize, x: u8, track: u8, step: usize, v: i16) {
    b[i * LANE] = x;
    b[i * LANE + 1] = track;
    b[i * LANE + 2 + 2 * step..i * LANE + 4 + 2 * step].copy_from_slice(&v.to_be_bytes());
}

#[test]
fn a_lock_takes_the_first_free_lane_and_reads_back() {
    let mut b = block();
    stock_lane(&mut b, 0, 0x1a, 3, 5, 0x100);
    let l = unsafe { Lanes::of_block(b.as_mut_ptr()) }.unwrap();
    unsafe {
        assert_eq!(l.get(3, 5, 0x48), -1);
        assert!(l.set(3, 5, 0x48, 0x2345));
        assert_eq!(l.find(3, 0x48), Some(1));
        assert_eq!(l.get(3, 5, 0x48), 0x2345);
        assert!(l.has(3, 5, 0x48));
        assert!(!l.has(3, 6, 0x48));
        assert_eq!(l.get(4, 5, 0x48), -1, "another track");
    }
    assert_eq!(
        count(&b, 3, 5),
        2,
        "the step counts the stock and the extended lock"
    );
}

#[test]
fn a_second_lock_of_the_row_uses_its_lane() {
    let mut b = block();
    let l = unsafe { Lanes::of_block(b.as_mut_ptr()) }.unwrap();
    unsafe {
        assert!(l.set(0, 1, 0x50, 10));
        assert!(l.set(0, 9, 0x50, 20));
        assert!(l.set(0, 9, 0x50, 30));
        assert_eq!(l.find(0, 0x50), Some(0));
        assert_eq!((l.get(0, 1, 0x50), l.get(0, 9, 0x50)), (10, 30));
    }
    assert_eq!(b[LANE], 0xff, "one lane only");
}

#[test]
fn clearing_the_last_lock_frees_the_lane() {
    let mut b = block();
    let l = unsafe { Lanes::of_block(b.as_mut_ptr()) }.unwrap();
    unsafe {
        assert!(l.set(2, 0, 0x47, 1));
        assert!(l.set(2, 7, 0x47, 2));
        assert!(l.clear(2, 0, 0x47));
        assert!(!l.clear(2, 0, 0x47), "nothing left there");
        assert_eq!(l.find(2, 0x47), Some(0));
        assert!(l.clear(2, 7, 0x47));
        assert_eq!(l.find(2, 0x47), None);
    }
    assert_eq!((b[0], b[1]), (0xff, 0xff));
    assert_eq!(count(&b, 2, 7), 0);
}

#[test]
fn a_full_block_refuses_a_new_lane_as_stock_does() {
    let mut b = block();
    for i in 0..LANES {
        stock_lane(&mut b, i, (i % 0x47) as u8, (i / 0x47) as u8, 0, 1);
    }
    let l = unsafe { Lanes::of_block(b.as_mut_ptr()) }.unwrap();
    let before = b.clone();
    assert!(!unsafe { l.set(0, 0, 0x47, 5) });
    assert_eq!(b, before, "nothing written");
}

#[test]
fn stock_indexes_and_bad_arguments_are_not_this_code_s() {
    let mut b = block();
    let l = unsafe { Lanes::of_block(b.as_mut_ptr()) }.unwrap();
    unsafe {
        assert!(!l.set(0, 0, 0x46, 5), "a stock index");
        assert!(
            !l.set(0, 0, FIRST + MAX as u32, 5),
            "past the extended rows"
        );
        assert!(!l.set(16, 0, 0x47, 5), "the FX track");
        assert!(!l.set(0, 128, 0x47, 5));
        assert!(!l.set(0, 0, 0x47, -1), "a negative value is no lock");
    }
    assert!(unsafe { Lanes::of_block(core::ptr::null_mut()) }.is_none());
}

#[test]
fn each_at_gives_the_extended_locks_of_a_step_only() {
    let mut b = block();
    stock_lane(&mut b, 0, 0x1a, 1, 4, 0x100);
    let l = unsafe { Lanes::of_block(b.as_mut_ptr()) }.unwrap();
    let mut got = Vec::new();
    unsafe {
        l.set(1, 4, 0x49, 7);
        l.set(1, 4, 0x47, 8);
        l.set(1, 5, 0x4a, 9);
        l.set(2, 4, 0x4b, 10);
        l.each_at(1, 4, |x, v| got.push((x, v)));
    }
    assert_eq!(got, std::vec![(0x49, 7), (0x47, 8)]);
}

#[test]
fn a_save_and_a_load_keep_the_extended_lanes() {
    let mut b = block();
    stock_lane(&mut b, 0, 0x1a, 1, 4, 0x100);
    let l = unsafe { Lanes::of_block(b.as_mut_ptr()) }.unwrap();
    unsafe {
        l.set(1, 4, 0x49, 7);
        l.set(15, 127, 0x79, 0x7fff);
    }
    // the stock converter copies every lane and writes a table byte that is wrong for an extended index; the fix writes the ids
    let mut saved = b[..LANES * LANE].to_vec();
    saved[LANE] = 0x33;
    saved[2 * LANE] = 0x44;
    unsafe { l.save(saved.as_mut_ptr()) };
    assert_eq!(saved[LANE], id::of_index(0x49).unwrap());
    assert_eq!(saved[2 * LANE], id::of_index(0x79).unwrap());
    assert_eq!(saved[0], 0x1a, "a stock lane keeps the converter's byte");

    // the stock loader resets the block and skips the extended ids; the load puts them back at their lane numbers
    let mut fresh = block();
    stock_lane(&mut fresh, 0, 0x1a, 1, 4, 0x100);
    fresh[COUNTS + STEPS + 4] = 1;
    let f = unsafe { Lanes::of_block(fresh.as_mut_ptr()) }.unwrap();
    unsafe { f.load(saved.as_ptr()) };
    assert_eq!(fresh[..LANES * LANE], b[..LANES * LANE]);
    assert_eq!(count(&fresh, 1, 4), 2);
    assert_eq!(count(&fresh, 15, 127), 1);
}

#[test]
fn a_saved_lane_of_a_stock_id_or_a_bad_track_is_not_loaded() {
    let mut saved = block()[..LANES * LANE].to_vec();
    saved[0] = 0x20; // a stock id: the stock loader's
    saved[1] = 0;
    saved[LANE] = id::ID[0];
    saved[LANE + 1] = 0x10; // the FX track
    let mut fresh = block();
    let before = fresh.clone();
    unsafe {
        Lanes::of_block(fresh.as_mut_ptr())
            .unwrap()
            .load(saved.as_ptr())
    };
    assert_eq!(fresh, before);
}

#[test]
fn a_step_clear_clamps_as_stock_and_frees_an_emptied_lane() {
    let mut b = block();
    let l = unsafe { Lanes::of_block(b.as_mut_ptr()) }.unwrap();
    unsafe {
        l.set(15, 127, 0x47, 1);
        l.set(15, 127, 0x48, 2);
        l.set(15, 3, 0x48, 3);
        assert!(l.clear_step(99, 200), "clamped to track 15, step 127");
        assert_eq!(l.find(15, 0x47), None, "emptied: freed");
        assert_eq!(l.get(15, 3, 0x48), 3, "another step stays");
        assert!(!l.clear_step(15, 127));
    }
    assert_eq!(count(&b, 15, 127), 0);
}

#[test]
fn a_stock_walker_never_matches_an_extended_lane() {
    let mut b = block();
    let l = unsafe { Lanes::of_block(b.as_mut_ptr()) }.unwrap();
    unsafe { l.set(2, 0, 0x50, 9) };
    assert_eq!(b[1], TAG | 2, "byte 1 is no track number");
}

#[test]
fn a_track_clear_frees_only_that_track() {
    let mut b = block();
    let l = unsafe { Lanes::of_block(b.as_mut_ptr()) }.unwrap();
    unsafe {
        l.set(1, 0, 0x50, 9);
        l.set(2, 0, 0x50, 8);
        l.clear_track(1);
        assert_eq!(l.find(1, 0x50), None);
        assert_eq!(l.get(2, 0, 0x50), 8);
    }
}

#[test]
fn a_track_copy_takes_every_extended_lane_to_the_other_block() {
    let mut a = block();
    let mut b = block();
    let src = unsafe { Lanes::of_block(a.as_mut_ptr()) }.unwrap();
    let dst = unsafe { Lanes::of_block(b.as_mut_ptr()) }.unwrap();
    unsafe {
        src.set(3, 0, 0x47, 1);
        src.set(3, 100, 0x79, 2);
        src.set(4, 0, 0x47, 5);
        dst.copy_track_from(&src, 3, 7);
        assert_eq!((dst.get(7, 0, 0x47), dst.get(7, 100, 0x79)), (1, 2));
        assert_eq!(dst.get(7, 0, 0x48), -1);
        assert_eq!(dst.find(4, 0x47), None, "only the source track");
    }
    assert_eq!(count(&b, 7, 100), 1);
}

#[test]
fn a_page_copy_overwrites_the_target_page() {
    let mut b = block();
    let l = unsafe { Lanes::of_block(b.as_mut_ptr()) }.unwrap();
    unsafe {
        l.set(0, 1, 0x47, 11);
        l.set(0, 18, 0x47, 22); // page 1, step 2: no lock there in page 0
        assert!(l.copy_page(0, 0, 1));
        assert_eq!((l.get(0, 17, 0x47), l.get(0, 18, 0x47)), (11, -1));
        assert_eq!(l.get(0, 1, 0x47), 11, "the source stays");
        assert!(!l.copy_page(0, 0, 8), "past 128 steps");
    }
    assert_eq!(count(&b, 0, 17), 1);
}

#[test]
fn a_shift_follows_the_stock_swaps_in_both_directions() {
    let mut b = block();
    let l = unsafe { Lanes::of_block(b.as_mut_ptr()) }.unwrap();
    unsafe {
        l.set(5, 0, 0x47, 10);
        l.set(5, 3, 0x47, 13);
        assert!(l.rotate(5, -1, 4));
        assert_eq!(
            (0..4).map(|s| l.get(5, s, 0x47)).collect::<Vec<_>>(),
            std::vec![-1, -1, 13, 10],
            "one earlier, the first to the end"
        );
        assert!(l.rotate(5, 1, 4));
        assert_eq!(
            (0..4).map(|s| l.get(5, s, 0x47)).collect::<Vec<_>>(),
            std::vec![10, -1, -1, 13],
            "and back"
        );
        assert!(!l.rotate(5, 1, 1));
    }
}

#[test]
fn a_paste_takes_the_clipboard_tracks_extended_lanes_onto_the_range() {
    // the clipboard: the copied pattern's lane block at +0x6a9, its track at +0x177bc
    let mut clip = std::vec![0u8; copy::CLIP_TRACK + 4];
    let mut copied = block();
    let c = unsafe { Lanes::of_block(copied.as_mut_ptr()) }.unwrap();
    unsafe {
        c.set(2, 16, 0x47, 7);
        c.set(2, 20, 0x48, 8);
        c.set(3, 16, 0x49, 9);
    }
    clip[copy::CLIP_LANES..copy::CLIP_LANES + LANES * LANE]
        .copy_from_slice(&copied[..LANES * LANE]);
    clip[copy::CLIP_TRACK..].copy_from_slice(&2u32.to_be_bytes());
    let mut b = block();
    let l = unsafe { Lanes::of_block(b.as_mut_ptr()) }.unwrap();
    unsafe {
        l.set(9, 33, 0x47, 1);
        l.paste_from(clip.as_ptr(), 9, 16, 32, 16);
        assert_eq!(
            (l.get(9, 32, 0x47), l.get(9, 33, 0x47), l.get(9, 36, 0x48)),
            (7, -1, 8)
        );
        assert_eq!(l.find(9, 0x49), None, "another track of the clipboard");
        l.paste_from(core::ptr::null(), 9, 0, 0, 128);
    }
    assert_eq!(count(&b, 9, 36), 1);
}
