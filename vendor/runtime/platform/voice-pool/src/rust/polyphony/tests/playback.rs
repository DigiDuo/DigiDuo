use dt2_polyphony::{Pool, Refusal, Reservations, StealOrder, VOICES};
use StealOrder::{Oldest, OwnTrackFirst};

#[test]
fn chord_is_protected_until_next_block_and_stale_offs_cannot_cut_it() {
    for order in [Oldest, OwnTrackFirst] {
        for track in 0..VOICES {
            let mut pool = Pool::new(order);
            let chord: [_; VOICES] = core::array::from_fn(|_| pool.start(track).unwrap().note);
            assert_eq!(chord[0].slot(), track);
            assert_eq!(pool.sounding(track), Some(u16::MAX));
            assert_eq!(pool.start(track), Err(Refusal::BlockFull));
            assert!(pool.release(chord[9]));
            assert!(!pool.release(chord[9]));
            assert_eq!(pool.start(track), Err(Refusal::BlockFull));
            pool.begin_block();
            let next = pool.start(track).unwrap();
            assert_eq!(next.replaced, Some(chord[9]));
            assert_eq!(next.note.slot(), chord[9].slot());
            assert!(!pool.finish(chord[9]));
            assert!(!pool.release(chord[9]));
            assert!(pool.release(next.note));
            assert!(pool.finish(next.note));
            assert!(!pool.finish(next.note));
        }
    }
}

#[test]
fn both_orders_prefer_tails_then_use_the_selected_tie_break() {
    for order in [Oldest, OwnTrackFirst] {
        for release in [false, true] {
            let mut pool = Pool::new(order);
            let notes: [_; VOICES] = core::array::from_fn(|t| pool.start(t).unwrap().note);
            if release {
                assert!(pool.release(notes[7]));
                assert!(pool.release(notes[4]));
            }
            pool.begin_block();
            let stolen = pool.start(7).unwrap().replaced;
            let victim = if order == OwnTrackFirst {
                7
            } else if release {
                4
            } else {
                0
            };
            assert_eq!(stolen, Some(notes[victim]));
            assert!(!pool.release(notes[victim]));
        }

        let mut pool = Pool::new(order);
        let notes: [_; VOICES] = core::array::from_fn(|t| pool.start(t).unwrap().note);
        assert!(pool.release(notes[9]));
        pool.begin_block();
        assert_eq!(pool.start(0).unwrap().replaced, Some(notes[9]));
        assert_eq!(pool.sounding(0), Some(1 | (1 << 9)));
        assert_eq!(pool.sounding(9), Some(0));
    }
}

#[test]
fn free_home_then_longest_idle_are_preferred_to_stealing() {
    let mut pool = Pool::new(Oldest);
    let notes: [_; VOICES] = core::array::from_fn(|t| pool.start(t).unwrap().note);
    for track in [12, 3, 8] {
        assert!(pool.finish(notes[track]));
    }
    pool.begin_block();
    for (track, slot) in [(8, 8), (0, 12), (0, 3)] {
        let a = pool.start(track).unwrap();
        assert_eq!(a.note.slot(), slot);
        assert_eq!(a.replaced, None);
    }
}

#[test]
fn mixed_reservations_keep_idle_capacity_private() {
    let mut pool = Pool::new(OwnTrackFirst);
    let mut counts = [0; VOICES];
    counts[0] = 4;
    counts[1] = 2;
    assert_eq!(pool.reconfigure(Reservations::new(counts).unwrap()), 0);
    for (track, cap) in [(2, 10), (0, 4), (1, 2)] {
        for _ in 0..cap {
            assert!(pool.start(track).unwrap().replaced.is_none());
        }
        assert_eq!(pool.start(track), Err(Refusal::BlockFull));
        assert_eq!(pool.sounding(track).unwrap().count_ones(), cap);
    }
    pool.begin_block();
    let protected = pool.sounding(1);
    for track in [0, 2, 15] {
        assert!(pool.start(track).unwrap().replaced.is_some());
        assert_eq!(pool.sounding(1), protected);
    }
}

#[test]
fn plan_changes_retire_only_incompatible_assignments_and_honour_stock_bypass() {
    let mut pool = Pool::new(Oldest);
    let a = pool.start(0).unwrap().note;
    let b = pool.start(1).unwrap().note;
    assert!(Reservations::new([2; VOICES]).is_err());
    assert_eq!(pool.sounding(1), Some(2));
    pool.begin_block();
    let mut counts = [0; VOICES];
    counts[0] = 16;
    assert_eq!(pool.reconfigure(Reservations::new(counts).unwrap()), 2);
    assert_eq!(pool.start(1), Err(Refusal::NoSharedSlots));
    assert!(pool.release(a));
    assert!(!pool.release(b));
    assert_eq!(pool.start(VOICES), Err(Refusal::InvalidTrack));
    assert_eq!(pool.sounding(usize::MAX), None);
    assert_eq!(pool.reconfigure(Reservations::new([1; VOICES]).unwrap()), 1);
    assert!(pool.is_stock());
    assert_eq!(pool.start(0), Err(Refusal::StockPath));
    assert_eq!(pool.reconfigure(Reservations::default()), 0);
    let fresh = pool.start(0).unwrap().note;
    assert_eq!(pool.stop_all(), 1);
    assert_eq!(pool.stop_all(), 0);
    let restarted = pool.start(0).unwrap().note;
    assert!(!pool.finish(a));
    assert!(!pool.release(fresh));
    assert!(pool.release(restarted));
}
