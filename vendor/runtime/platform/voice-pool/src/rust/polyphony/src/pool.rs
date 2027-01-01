use crate::{select_slot, Phase, Reservations, VOICES};

/// Both candidates prioritise release tails over held notes. No default pending review.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum StealOrder {
    Oldest,
    OwnTrackFirst,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Refusal {
    InvalidTrack,
    StockPath,
    NoSharedSlots,
    BlockFull,
}

/// Retain this identity with the input event until its release and completion.
/// A reused slot has a different identity, even for a repeated key.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct NoteId {
    slot: u8,
    generation: u64,
}

impl NoteId {
    pub fn slot(self) -> usize {
        self.slot.into()
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Assignment {
    pub note: NoteId,
    /// The caller owns the audible transition when a note is displaced.
    pub replaced: Option<NoteId>,
}

#[derive(Clone, Copy)]
struct Binding {
    track: u8,
    releasing: bool,
}

#[derive(Clone, Copy, Default)]
struct Slot {
    binding: Option<Binding>,
    // Event sequence at the last start or completion. Smaller means older.
    since: u64,
}

impl Slot {
    fn id(&self, index: usize) -> Option<NoteId> {
        self.binding.map(|_| NoteId {
            slot: index as u8,
            generation: self.since,
        })
    }
}

pub struct Pool {
    plan: Reservations,
    order: StealOrder,
    slots: [Slot; VOICES],
    // A control edit needs only this track's mask, including its release tails.
    sounding: [u16; VOICES],
    started: u16,
    sequence: u64,
}

impl Pool {
    pub fn new(order: StealOrder) -> Self {
        Self {
            plan: Reservations::default(),
            order,
            slots: [Slot::default(); VOICES],
            sounding: [0; VOICES],
            started: 0,
            sequence: 0,
        }
    }

    /// Call once before processing any starts in the next audio block.
    pub fn begin_block(&mut self) {
        self.started = 0;
    }

    /// Apply a validated plan at a block boundary. Preserve eligible bindings.
    /// Retire every managed slot when handing playback back to stock.
    #[must_use = "silence the returned slots before applying any new attacks"]
    pub fn reconfigure(&mut self, plan: Reservations) -> u16 {
        let mut retired = 0;
        for index in 0..VOICES {
            if let Some(binding) = self.slots[index].binding {
                let bit = 1 << index;
                if plan.is_stock() || plan.mask(binding.track.into()).unwrap_or(0) & bit == 0 {
                    self.retire(index);
                    retired |= bit;
                }
            }
        }
        self.plan = plan;
        retired
    }

    pub fn is_stock(&self) -> bool {
        self.plan.is_stock()
    }

    /// Slots to update for a source-track edit, including release tails.
    pub fn sounding(&self, track: usize) -> Option<u16> {
        self.sounding.get(track).copied()
    }

    fn candidate(&self, track: usize) -> Result<usize, Refusal> {
        let allowed = self.plan.mask(track).ok_or(Refusal::InvalidTrack)?;
        if self.is_stock() {
            return Err(Refusal::StockPath);
        }
        if allowed == 0 {
            return Err(Refusal::NoSharedSlots);
        }
        select_slot(track, allowed, self.started, self.order, |i| {
            let slot = self.slots[i];
            let phase = match slot.binding {
                None => Phase::Idle,
                Some(b) if b.releasing => Phase::Tail,
                Some(_) => Phase::Held,
            };
            let own = slot.binding.is_some_and(|b| usize::from(b.track) == track);
            (phase, own, self.sequence - slot.since)
        })
        .ok_or(Refusal::BlockFull)
    }

    /// Allocate once per admitted note. The caller supplies pitch and velocity to
    /// the chosen slot and keeps the ID with the gate, independently of pitch.
    pub fn start(&mut self, track: usize) -> Result<Assignment, Refusal> {
        let index = self.candidate(track)?;
        let replaced = self.slots[index].id(index);
        let bit = 1 << index;
        if let Some(old) = self.slots[index].binding {
            self.sounding[usize::from(old.track)] &= !bit;
        }
        self.sequence += 1;
        self.slots[index] = Slot {
            binding: Some(Binding {
                track: track as u8,
                releasing: false,
            }),
            since: self.sequence,
        };
        self.started |= bit;
        self.sounding[track] |= bit;
        Ok(Assignment {
            note: NoteId {
                slot: index as u8,
                generation: self.sequence,
            },
            replaced,
        })
    }

    /// A note-off begins a tail. Only a matching first release emits a gate edge.
    pub fn release(&mut self, note: NoteId) -> bool {
        let slot = &mut self.slots[note.slot()];
        let Some(binding) = &mut slot.binding else {
            return false;
        };
        if slot.since != note.generation || binding.releasing {
            return false;
        }
        binding.releasing = true;
        true
    }

    /// Accept completion from a tail or a one-shot that ended before key-up.
    pub fn finish(&mut self, note: NoteId) -> bool {
        let index = note.slot();
        if self.slots[index].id(index) != Some(note) {
            return false;
        }
        self.retire(index);
        true
    }

    fn retire(&mut self, index: usize) {
        if let Some(old) = self.slots[index].binding.take() {
            self.sounding[usize::from(old.track)] &= !(1 << index);
            self.sequence += 1;
            self.slots[index].since = self.sequence;
        }
    }

    /// Drop managed notes on panic or unload. Keep IDs monotonic across resets.
    #[must_use = "silence the returned slots"]
    pub fn stop_all(&mut self) -> u16 {
        let mut retired = 0;
        for index in 0..VOICES {
            if self.slots[index].binding.is_some() {
                self.retire(index);
                retired |= 1 << index;
            }
        }
        self.started = 0;
        retired
    }
}
