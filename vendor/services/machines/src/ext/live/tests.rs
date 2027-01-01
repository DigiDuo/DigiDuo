use super::*;

#[test]
fn a_held_row_reads_its_value_until_the_track_is_released() {
    let mut l = Live::new();
    assert_eq!(l.held(2, 0), None);
    l.hold(2, FIRST, 0x1234);
    l.hold(2, FIRST + 40, 7);
    assert_eq!(l.held(2, 0), Some(0x1234));
    assert_eq!(l.held(2, 40), Some(7), "a row in the second mask word");
    assert_eq!(l.held(3, 0), None, "another track");
    l.release(2);
    assert_eq!((l.held(2, 0), l.held(2, 40)), (None, None));
}

#[test]
fn stock_indexes_tracks_past_15_and_rows_past_the_last_are_ignored() {
    let mut l = Live::new();
    l.hold(0, 0x46, 1);
    l.hold(16, FIRST, 1);
    l.hold(0, FIRST + MAX as u32, 1);
    l.release(16);
    assert!((0..MAX).all(|e| l.held(0, e).is_none()));
}

#[test]
fn a_turned_row_stays_across_trigs_a_lock_on_it_does_not() {
    let mut l = Live::new();
    l.turn(1, FIRST + 3, 99); // a CC
    l.release_locks(1); // the next trig: no lock was on the row
    assert_eq!(
        l.held(1, 3),
        Some(99),
        "a CC value lasts across trigs (the stock mirror write sets no locked bit)"
    );
    assert_eq!(l.mask(1), 1 << 3);
    l.hold(1, FIRST + 3, 5); // a lock on the same row overwrites it
    l.hold(1, FIRST + 40, 6);
    assert_eq!((l.held(1, 3), l.held(1, 40)), (Some(5), Some(6)));
    l.release_locks(1); // the stock restore gives the locked rows the sound's value back
    assert_eq!((l.held(1, 3), l.held(1, 40)), (None, None));
    l.turn(1, FIRST + 7, 1);
    l.release(1); // the trig of a new sound: everything
    assert_eq!(l.held(1, 7), None);
}

#[test]
fn a_store_in_the_sound_ends_a_turn_of_the_row() {
    let mut l = Live::new();
    l.turn(4, FIRST + 2, 50);
    l.forget_turn(4, 2);
    l.forget_turn(16, 2); // past the tracks: nothing
    assert_eq!(l.held(4, 2), None);
}

#[test]
fn untouched_tracks_still_publish_locks_and_a_reset_allows_new_turns() {
    let mut state = Live::new();
    for t in [0, 15] {
        state.hold(t, FIRST + 50, 123);
        assert_eq!(state.mask(t as usize), 1 << 50);
        state.turn(t, FIRST + 7, 456);
        assert_eq!(state.mask(t as usize), (1 << 50) | (1 << 7));
        state.release_locks(t);
        assert_eq!(state.mask(t as usize), 1 << 7);
        state.forget_turn(t, 7);
        assert_eq!(state.mask(t as usize), 0);
        state.turn(t, FIRST + 4, 1);
        state.release(t);
        assert_eq!(state.mask(t as usize), 0);
        state.turn(t, FIRST + 48, 2);
        assert_eq!(state.mask(t as usize), 1 << 48);
    }
}

#[test]
fn each_live_change_invalidates_only_its_track_without_losing_the_held_value() {
    let mut state = Live::new();
    for t in [0, 15] {
        let index = t as usize;
        assert!(!state.take_changed(index));
        state.turn(t, FIRST, 123);
        state.turn(t, FIRST, 321);
        assert!(!state.take_changed(15 - index));
        assert!(state.take_changed(index));
        assert!(!state.take_changed(index));
        assert_eq!(state.held(t, 0), Some(321));
        state.release_locks(t);
        assert!(!state.take_changed(index));
        state.forget_turn(t, 0);
        assert!(state.take_changed(index));
        assert_eq!(state.held(t, 0), None);
        state.hold(t, FIRST + 50, 456);
        assert!(state.take_changed(index));
        assert_eq!(state.held(t, 50), Some(456));
        state.release_locks(t);
        assert!(state.take_changed(index));
        assert_eq!(state.held(t, 50), None);
        state.turn(t, FIRST, 999);
        assert!(state.take_changed(index));
        state.release(t);
        assert!(state.take_changed(index));
        assert_eq!(state.mask(index), 0);
    }
}
