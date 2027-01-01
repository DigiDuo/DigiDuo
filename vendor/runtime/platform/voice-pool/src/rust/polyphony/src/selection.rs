use crate::{StealOrder, VOICES};

#[derive(Clone, Copy, PartialOrd, Ord, PartialEq, Eq)]
pub enum Phase {
    Idle,
    Tail,
    Held,
}

/// Read the phase, ownership and age only for eligible slots. The host counts
/// events and the block interrupt counts elapsed blocks. Equal ages keep the
/// lower slot. An idle home slot always wins.
pub fn select_slot<A: Ord>(
    track: usize,
    allowed: u16,
    started: u16,
    order: StealOrder,
    mut read: impl FnMut(usize) -> (Phase, bool, A),
) -> Option<usize> {
    let eligible = allowed & !started;
    let mut best = None;
    for i in 0..VOICES {
        if eligible & (1 << i) == 0 {
            continue;
        }
        let (phase, own, age) = read(i);
        if phase == Phase::Idle && i == track {
            return Some(i);
        }
        let other = phase != Phase::Idle && order == StealOrder::OwnTrackFirst && !own;
        let rank = (phase, other, core::cmp::Reverse(age));
        if best.as_ref().is_none_or(|(_, prev)| rank < *prev) {
            best = Some((i, rank));
        }
    }
    best.map(|(slot, _)| slot)
}
