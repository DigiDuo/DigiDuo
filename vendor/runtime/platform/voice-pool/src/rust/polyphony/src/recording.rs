//! Logical note-list edits for one already-selected trig. The caller owns timing,
//! pattern identity, input matching and storage. This is not a firmware record layout.

use crate::VOICES;
use core::num::NonZeroU32;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Note {
    pub pitch: u8,
    pub velocity: u8,
    /// None while this gate is still open. Units are sequencer ticks.
    pub length: Option<NonZeroU32>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RecordError {
    InvalidNote,
    DuplicateInput,
    Full,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Entry {
    note: Note,
    pending: Option<u64>,
}

#[derive(Default, Debug, PartialEq, Eq)]
pub struct Chord {
    entries: [Option<Entry>; VOICES],
}

/// A stock trig may have empty entries between pitches. Search past them
/// for an existing pitch before consuming the first spare entry.
pub fn overdub_slot(pitch: u8, mut read: impl FnMut(usize) -> Option<u8>) -> Option<usize> {
    let mut free = None;
    for i in 0..VOICES {
        match read(i) {
            Some(p) if p == pitch => return Some(i),
            None if free.is_none() => free = Some(i),
            _ => {}
        }
    }
    free
}

impl Chord {
    /// Use an input event ID unique across outstanding gates, independent of
    /// playback slots. A repeated pitch replaces only that entry, even at capacity.
    pub fn press(&mut self, input: u64, pitch: u8, velocity: u8) -> Result<(), RecordError> {
        if pitch > 127 || !(1..=127).contains(&velocity) {
            return Err(RecordError::InvalidNote);
        }
        if self
            .entries
            .iter()
            .flatten()
            .any(|e| e.pending == Some(input))
        {
            return Err(RecordError::DuplicateInput);
        }
        let index = overdub_slot(pitch, |i| self.entries[i].map(|e| e.note.pitch))
            .ok_or(RecordError::Full)?;
        self.entries[index] = Some(Entry {
            note: Note {
                pitch,
                velocity,
                length: None,
            },
            pending: Some(input),
        });
        Ok(())
    }

    /// An off for a refused or superseded note must not shorten another gate.
    pub fn release(&mut self, input: u64, length: NonZeroU32) -> bool {
        let Some(entry) = self
            .entries
            .iter_mut()
            .flatten()
            .find(|e| e.pending == Some(input))
        else {
            return false;
        };
        entry.note.length = Some(length);
        entry.pending = None;
        true
    }

    pub fn notes(&self) -> impl Iterator<Item = Note> + '_ {
        self.entries.iter().flatten().map(|e| e.note)
    }
}
