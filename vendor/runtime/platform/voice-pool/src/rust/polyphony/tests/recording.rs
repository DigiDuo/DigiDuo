use core::num::NonZeroU32;
use dt2_polyphony::recording::{Chord, RecordError};
use dt2_polyphony::{Pool, Reservations, StealOrder, VOICES};

fn ticks(n: u32) -> NonZeroU32 {
    NonZeroU32::new(n).unwrap()
}

#[test]
fn independent_gates_survive_steals_and_replay_as_one_chord() {
    let mut chord = Chord::default();
    let mut pool = Pool::new(StealOrder::Oldest);
    let mut counts = [0; VOICES];
    counts[0] = 2;
    assert_eq!(pool.reconfigure(Reservations::new(counts).unwrap()), 0);
    for i in 0..16u8 {
        pool.begin_block();
        chord.press(i.into(), 48 + i, 110 - i).unwrap();
        assert_eq!(pool.start(0).unwrap().replaced.is_some(), i >= 2);
    }
    assert_eq!(pool.sounding(0), Some(3));
    for i in (0..16u8).rev() {
        assert!(chord.release(i.into(), ticks(16 - u32::from(i))));
    }
    // Restore DYN and replay, giving each note its own due tick.
    assert_eq!(pool.stop_all(), 3);
    assert_eq!(pool.reconfigure(Reservations::default()), 0);
    let replay: Vec<_> = chord
        .notes()
        .map(|note| (note, pool.start(0).unwrap().note))
        .collect();
    assert_eq!(pool.sounding(0), Some(u16::MAX));
    for (i, (n, _)) in replay.iter().enumerate() {
        assert_eq!((n.pitch, n.velocity), (48 + i as u8, 110 - i as u8));
        assert_eq!(n.length, Some(ticks(16 - i as u32)));
    }
    for t in 1..=16u32 {
        for &(note, id) in &replay {
            if note.length == Some(ticks(t)) {
                assert!(pool.release(id));
                assert!(pool.finish(id));
            }
        }
        assert_eq!(pool.sounding(0).unwrap().count_ones(), 16 - t);
    }
}

#[test]
fn full_chord_rejects_new_pitches_but_accepts_overdub() {
    let mut chord = Chord::default();
    for i in 0..16u8 {
        chord.press(i.into(), 60 + i, 80).unwrap();
    }
    let before: Vec<_> = chord.notes().collect();
    assert_eq!(chord.press(16, 76, 64), Err(RecordError::Full));
    assert_eq!(chord.press(4, 73, 64), Err(RecordError::DuplicateInput));
    assert_eq!(chord.press(17, 60, 0), Err(RecordError::InvalidNote));
    assert_eq!(chord.press(18, 128, 80), Err(RecordError::InvalidNote));
    assert!(!chord.release(16, ticks(1)));
    assert!(chord.notes().eq(before.iter().copied()));
    chord.press(19, 64, 115).unwrap();
    assert!(!chord.release(4, ticks(1)));
    assert!(chord.release(19, ticks(24)));
    assert!(!chord.release(19, ticks(25)));
    assert_eq!(chord.notes().count(), 16);
    for (i, n) in chord.notes().enumerate() {
        if i == 4 {
            assert_eq!((n.pitch, n.velocity, n.length), (64, 115, Some(ticks(24))));
        } else {
            assert_eq!(n, before[i]);
        }
    }
}

#[test]
fn overdubbing_a_padded_trig_reuses_existing_pitch_before_empty_entry() {
    let mut notes = [None; VOICES];
    notes[0] = Some(48);
    notes[3] = Some(64);
    let slot = |pitch| dt2_polyphony::recording::overdub_slot(pitch, |i| notes[i]);
    assert_eq!(slot(64), Some(3));
    assert_eq!(slot(60), Some(1));
}
