use dt2_polyphony::{OverCapacity, Reservations, VOICES};

#[test]
fn default_is_all_dynamic() {
    let plan = Reservations::default();
    assert_eq!(plan, Reservations::new([0; VOICES]).unwrap());
    assert!(!plan.is_stock());
    for track in 0..VOICES {
        assert_eq!(plan.mask(track), Some(u16::MAX));
    }
    assert_eq!(plan.mask(VOICES), None);
}

#[test]
fn reserve_homes_before_extras_and_wrap() {
    let mut counts = [0; VOICES];
    counts[0] = 1;
    counts[14] = 3;
    counts[15] = 1;
    let plan = Reservations::new(counts).unwrap();
    assert_eq!(plan.mask(0), Some(1));
    assert_eq!(plan.mask(15), Some(1 << 15));
    assert_eq!(plan.mask(14), Some(1 << 14 | 0b110));
    assert_eq!(plan.mask(2), Some(0x3ff8));
}

#[test]
fn every_four_track_combination_in_a_sixteen_slot_pool() {
    // Include two neighbouring home slots, the wrap and a gap.
    let mut counts = [0; VOICES];
    for mut input in 0..17usize.pow(4) {
        for track in [0, 1, 8, 15] {
            counts[track] = (input % 17) as u8;
            input /= 17;
        }
        let total: usize = counts.iter().map(|&n| usize::from(n)).sum();
        let plan = Reservations::new(counts);
        if total > VOICES {
            assert_eq!(plan, Err(OverCapacity));
            continue;
        }
        let plan = plan.unwrap();
        let mut used = 0;
        for (track, &n) in counts.iter().enumerate() {
            if n != 0 {
                let mask = plan.mask(track).unwrap();
                assert_eq!(mask.count_ones(), u32::from(n));
                assert_ne!(mask & (1 << track), 0);
                assert_eq!(mask & used, 0);
                used |= mask;
            }
        }
        for (track, &n) in counts.iter().enumerate() {
            if n == 0 {
                assert_eq!(plan.mask(track), Some(!used));
            }
        }
    }
    assert_eq!(Reservations::new([255; VOICES]), Err(OverCapacity));
}
