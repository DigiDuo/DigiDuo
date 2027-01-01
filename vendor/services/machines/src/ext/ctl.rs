//! The control word of an extended row or of a shown parameter word (`ctl` of `<dk/page/ext.h>`, finding 182): its MIDI CC and NRPN and its flags. Bits 0..7 the CC
//! (`0x80 | cc`, 0: none), bits 8..23 the NRPN (`0x8000 | msb << 7 | lsb`, 0: none; the firmware's NRPN number is `msb << 7 | lsb`, as T1 `+0x1c`), bits 24..26 the
//! flags `MOD` (an LFO and modulation destination), `FINE` (the firmware's fine turn), `NOLOCK` (a row without a knob, which no lock names). Other bits are refused.

/// One control word.
#[derive(Clone, Copy, Default, PartialEq, Eq, Debug)]
#[repr(transparent)]
pub struct Ctl(u32);

const CC_ON: u32 = 0x80;
const NRPN_ON: u32 = 0x8000;
pub const MOD: u32 = 1 << 24;
pub const FINE: u32 = 1 << 25;
pub const NOLOCK: u32 = 1 << 26;
const FLAGS: u32 = MOD | FINE | NOLOCK;

impl Ctl {
    pub const fn new(v: u32) -> Ctl {
        Ctl(v)
    }

    pub fn word(&self) -> u32 {
        self.0
    }

    /// Whether the word is one a record may hold: a CC byte of 0 or `0x80 | cc`, an NRPN of 0 or `0x8000 | n`, known flags only.
    pub fn valid(&self) -> bool {
        let cc = self.0 & 0xff;
        let nrpn = self.0 >> 8 & 0xffff;
        (cc == 0 || cc & CC_ON != 0)
            && (nrpn == 0 || nrpn & NRPN_ON != 0)
            && self.0 & !(0x00ff_ffff | FLAGS) == 0
    }

    /// The CC number, `None` for none.
    pub fn cc(&self) -> Option<u32> {
        (self.0 & CC_ON != 0).then_some(self.0 & 0x7f)
    }

    /// The NRPN number (`msb << 7 | lsb`), `None` for none.
    pub fn nrpn(&self) -> Option<u32> {
        let n = self.0 >> 8 & 0xffff;
        (n & NRPN_ON != 0).then_some(n & 0x3fff)
    }

    pub fn is_mod(&self) -> bool {
        self.0 & MOD != 0
    }

    pub fn fine(&self) -> bool {
        self.0 & FINE != 0
    }

    pub fn nolock(&self) -> bool {
        self.0 & NOLOCK != 0
    }

    /// The firmware's parameter table words of the CC (`+0x18`: the CC in the high half, no second CC in the low half; -1 for none) and of the NRPN (`+0x1c`, -1
    /// for none).
    pub fn table_words(&self) -> (u32, u32) {
        let cc = match self.cc() {
            Some(c) => c << 16 | 0xffff,
            None => 0xffff_ffff,
        };
        (cc, self.nrpn().unwrap_or(0xffff_ffff))
    }
}

#[cfg(test)]
mod tests;
