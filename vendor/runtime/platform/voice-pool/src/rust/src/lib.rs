//! Integer-only boundary for the local sequencer prototype. The interrupt
//! owns the live envelopes, pending fades and note lengths.
#![no_std]

use dt2_polyphony::{select_slot, Phase, Reservations, StealOrder, VOICES};

#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! {
    loop {}
}

/// The final word is the shared mask. Publish only complete, valid plans.
#[no_mangle]
pub extern "C" fn vp_plan(counts: &[u8; VOICES], out: &mut [u16; VOICES + 1]) -> u32 {
    let Ok(plan) = Reservations::new(*counts) else {
        return 0;
    };
    let mut shared = u16::MAX;
    for (i, &count) in counts.iter().enumerate() {
        let mask = if count == 0 {
            0
        } else {
            plan.mask(i).unwrap_or(0)
        };
        out[i] = mask;
        shared &= !mask;
    }
    out[VOICES] = shared;
    1
}

/// Each call sees the current block, including notes started earlier in it.
/// Preserve the local instrument's preference for stealing its own track.
#[no_mangle]
pub extern "C" fn vp_select(
    track: u32,
    allowed: u32,
    started: u32,
    held: u32,
    tails: u32,
    own: u32,
    age: &[u32; VOICES],
) -> u32 {
    select_slot(
        track as usize,
        allowed as u16,
        started as u16,
        StealOrder::OwnTrackFirst,
        |i| {
            let bit = 1 << i;
            let phase = if held & bit != 0 {
                Phase::Held
            } else if tails & bit != 0 {
                Phase::Tail
            } else {
                Phase::Idle
            };
            (phase, own & bit != 0, age[i])
        },
    )
    .unwrap_or(VOICES) as u32
}

/// The caller decodes relative note bytes and marks empty entries with 0xff.
#[no_mangle]
pub extern "C" fn vp_overdub(pitch: u32, notes: &[u8; VOICES]) -> u32 {
    dt2_polyphony::recording::overdub_slot(pitch as u8, |i| (notes[i] != 0xff).then_some(notes[i]))
        .unwrap_or(VOICES) as u32
}
