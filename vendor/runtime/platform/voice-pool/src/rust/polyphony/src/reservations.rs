use crate::VOICES;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct OverCapacity;

/// Built on a settings edit. Each mask lists the only slots that track can use.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Reservations {
    allowed: [u16; VOICES],
    stock: bool,
}

impl Default for Reservations {
    fn default() -> Self {
        Self {
            allowed: [u16::MAX; VOICES],
            stock: false,
        }
    }
}

impl Reservations {
    /// Zero shares all unreserved slots. A positive count is both a guarantee and a cap.
    pub fn new(counts: [u8; VOICES]) -> Result<Self, OverCapacity> {
        if counts.iter().map(|&n| usize::from(n)).sum::<usize>() > VOICES {
            return Err(OverCapacity);
        }

        let mut allowed = [0; VOICES];
        let mut free = u16::MAX;
        // Give every reserving track its own slot before distributing any extras.
        for (track, count) in counts.iter().enumerate() {
            if *count > 0 {
                allowed[track] = 1 << track;
                free &= !allowed[track];
            }
        }

        for (track, &count) in counts.iter().enumerate() {
            // Search clockwise from the home slot, wrapping at slot 15.
            let mut needed = count.saturating_sub(1);
            for offset in 1..VOICES {
                if needed == 0 {
                    break;
                }
                let bit = 1 << ((track + offset) % VOICES);
                if free & bit != 0 {
                    allowed[track] |= bit;
                    free &= !bit;
                    needed -= 1;
                }
            }
        }

        for (mask, count) in allowed.iter_mut().zip(counts) {
            if count == 0 {
                *mask = free;
            }
        }
        Ok(Self {
            allowed,
            stock: counts == [1; VOICES],
        })
    }

    pub fn mask(&self, track: usize) -> Option<u16> {
        self.allowed.get(track).copied()
    }

    /// The caller can pass the original frame through unchanged.
    pub fn is_stock(&self) -> bool {
        self.stock
    }
}
