//! Local model of the sequencer decisions in ElekLabs/digikit#1510.
//! Tracks and slots are zero-based. No timing, device access or audio rendering here.
#![no_std]
#![forbid(unsafe_code)]

mod pool;
pub mod recording;
mod reservations;
mod selection;

pub use pool::{Assignment, NoteId, Pool, Refusal, StealOrder};
pub use reservations::{OverCapacity, Reservations};
pub use selection::{select_slot, Phase};

/// One bit per physical slot. Both tracks and slots number 0 through 15.
pub const VOICES: usize = u16::BITS as usize;
