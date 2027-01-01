use dt2_polyphony::{NoteId, Pool, Refusal, StealOrder, VOICES};

#[derive(Clone, Copy)]
struct Voice {
    note: NoteId,
    track: usize,
    pitch: u8,
    velocity: u8,
    level: u8,
}

/// Host stand-in for frame routing. No audio rendering or device timing.
#[derive(Default)]
struct Frame {
    slots: [Option<Voice>; VOICES],
    levels: [u8; VOICES],
}

impl Frame {
    fn play(&mut self, pool: &mut Pool, track: usize, pitch: u8, velocity: u8) {
        let assignment = pool.start(track).unwrap();
        let index = assignment.note.slot();
        assert_eq!(assignment.replaced, self.slots[index].map(|v| v.note));
        self.slots[index] = Some(Voice {
            note: assignment.note,
            track,
            pitch,
            velocity,
            level: self.levels[track],
        });
        if let Some(old) = assignment.replaced {
            assert!(!pool.release(old));
            assert!(!pool.finish(old));
        }
    }

    fn turn(&mut self, pool: &Pool, track: usize, level: u8) {
        self.levels[track] = level;
        let mut mask = pool.sounding(track).unwrap();
        while mask != 0 {
            let index = mask.trailing_zeros() as usize;
            let voice = self.slots[index].as_mut().unwrap();
            assert_eq!(voice.track, track);
            voice.level = level;
            mask &= mask - 1;
        }
    }

    fn verify(&self, pool: &Pool) {
        // Independently derive expected target masks from the delivered assignments.
        let mut expected = [0; VOICES];
        for (slot, voice) in self.slots.iter().enumerate() {
            let v = voice.unwrap();
            assert_eq!(v.note.slot(), slot);
            assert_eq!(v.level, self.levels[v.track]);
            expected[v.track] |= 1 << slot;
        }
        for (track, mask) in expected.into_iter().enumerate() {
            assert_eq!(pool.sounding(track), Some(mask));
        }
    }
}

#[test]
fn one_track_sixteen_pitches_independent_gates_and_live_controls() {
    let mut pool = Pool::new(StealOrder::Oldest);
    let mut frame = Frame::default();
    for i in 0..16 {
        frame.play(&mut pool, 0, 48 + i, 110 - i);
    }
    for level in 0..=127 {
        frame.turn(&pool, 0, level);
        frame.verify(&pool);
    }
    for i in (0..VOICES).rev() {
        let v = frame.slots[i].unwrap();
        assert_eq!((v.pitch, v.velocity), (48 + i as u8, 110 - i as u8));
        assert!(pool.release(v.note));
        frame.turn(&pool, 0, i as u8);
        assert_eq!(frame.slots[i].unwrap().level, i as u8);
        assert!(pool.finish(v.note));
        frame.slots[i] = None;
        assert_eq!(pool.sounding(0), Some((1 << i) - 1));
    }
}

#[test]
fn all_dynamic_retriggers_and_encoder_sweeps_keep_source_ownership() {
    for order in [StealOrder::Oldest, StealOrder::OwnTrackFirst] {
        let mut pool = Pool::new(order);
        let mut frame = Frame::default();
        for t in 0..VOICES {
            frame.play(&mut pool, t, 60, 100);
        }
        for block in 0..4096usize {
            pool.begin_block();
            let index = (block * 7) % VOICES;
            let old = frame.slots[index].unwrap();
            assert!(pool.release(old.note));
            let source = (old.track + 1) % VOICES;
            frame.play(&mut pool, source, 60, 96);
            assert_eq!(frame.slots[index].unwrap().track, source);
            // Repeated pitch, new velocity. Attack protection holds even under overload.
            for i in 1..VOICES {
                let track = if block % 2 == 0 {
                    source
                } else {
                    (source + i) % VOICES
                };
                frame.play(&mut pool, track, 60, i as u8);
            }
            assert_eq!(pool.start(source), Err(Refusal::BlockFull));
            frame.verify(&pool);
            for track in 0..VOICES {
                frame.turn(&pool, track, ((block + 7 * track) % 128) as u8);
            }
            frame.verify(&pool);
        }
        assert_eq!(pool.stop_all(), u16::MAX);
    }
}
