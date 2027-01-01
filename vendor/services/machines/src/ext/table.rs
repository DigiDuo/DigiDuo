//! The extended rows of the run-time machine types: for each reserved type its rows (range, default, display) and its text lists, and for each reserved parameter row the
//! (type, row) it shows. One `repr(C)` static, `DKRT_EXT`: the getter, setter and formatter hooks of the firmware read it from any task without entering the owner (the
//! firmware asks for a value from the sequencer and MIDI paths too); only the owner writes it, at `attach` and `detach`, before a machine is published and after it is
//! taken back.
use super::ctl::Ctl;
use super::format::{Format, List};
use super::slab::MAX;
use core::ptr::addr_of_mut;
use dkrt_sdk::limits;

/// The reserved machine types and parameter rows (`[limits.max]`).
const TYPES: usize = limits::MACHINE_ROWS;
const PARAMS: usize = limits::PARAM_ROWS;
/// The text lists of one type, and the "no list" index.
pub const LISTS: usize = 4;
pub const NO_LIST: u8 = 0xff;
/// The "no row" mark of a parameter row. Every "none" of the table is 0, so `DKRT_EXT` starts all zero and lies in the service file's bss, not its image (9.5 KB:
/// the staging limit of a service file, finding 179 §3).
const NONE: u16 = 0;

/// One extended row: its range, default, display and text list (`NO_LIST`: none), its control word (MIDI, modulation; `ctl`), and the parameter code that shows it.
#[derive(Clone, Copy, Default, PartialEq, Eq, Debug)]
#[repr(C)]
pub struct Row {
    min: i32,
    max: i32,
    def: i32,
    format: Format,
    /// the list plus one (0: `NO_LIST`)
    list: u8,
    code: u16,
    ctl: Ctl,
}

impl Row {
    pub const fn new(min: i32, max: i32, def: i32, format: Format, list: u8) -> Row {
        Row {
            min,
            max,
            def,
            format,
            list: list.wrapping_add(1),
            code: 0,
            ctl: Ctl::new(0),
        }
    }
    /// The row with control word `ctl`.
    pub const fn with_ctl(mut self, ctl: Ctl) -> Row {
        self.ctl = ctl;
        self
    }
    pub fn ctl(&self) -> Ctl {
        self.ctl
    }
    pub fn min(&self) -> i32 {
        self.min
    }
    pub fn max(&self) -> i32 {
        self.max
    }
    pub fn def(&self) -> i32 {
        self.def
    }
    pub fn format(&self) -> Format {
        self.format
    }
    pub fn list(&self) -> u8 {
        self.list.wrapping_sub(1)
    }
    pub fn code(&self) -> u32 {
        self.code as u32
    }
    /// `v` inside the range.
    pub fn clamp(&self, v: i32) -> i32 {
        v.max(self.min).min(self.max)
    }
}

/// The parameter words of one type that a `PARAM_SHOW` record gives a control word (their code and the word), for the MIDI lookups.
pub const SHOWS: usize = 8;

/// The rows of one type and where its lists are (address and count of a text record's bytes; the record block stays while the module is loaded).
#[derive(Clone, Copy)]
#[repr(C)]
struct TypeRows {
    count: u32,
    rows: [Row; MAX],
    lists: [(*const u8, u32, u32); LISTS],
    shows: [(u16, Ctl); SHOWS],
    /// The body of the type's `DSP_MAP` record (null: none); the record block stays while the module is loaded.
    dsp: *const u8,
    /// 1 when a knob page of the type binds the track's stock TUNE (`STOCK_TUNE`): the type plays the stock TUNE word; 0: the word is held neutral (`stock_tune`).
    tune: u32,
}

/// The display of a parameter word that a `PARAM_SHOW` record names (by its reserved parameter row): the format, the list plus one, the type slot plus one, the
/// word's maximum (for `INF`). All zero: none.
#[derive(Clone, Copy, Default)]
#[repr(C)]
struct Shown {
    format: Format,
    list: u8,
    slot: u8,
    max: i32,
}

const EMPTY_ROW: Row = Row::new(0, 0, 0, Format::new(0, 0, 0), NO_LIST);
const EMPTY_TYPE: TypeRows = TypeRows {
    count: 0,
    rows: [EMPTY_ROW; MAX],
    lists: [(core::ptr::null(), 0, 0); LISTS],
    shows: [(0, Ctl::new(0)); SHOWS],
    dsp: core::ptr::null(),
    tune: 0,
};
const NO_SHOWN: Shown = Shown {
    format: Format::new(0, 0, 0),
    list: 0,
    slot: 0,
    max: 0,
};

/// MIDI numbers: a CC or an NRPN (the firmware's two lookups, `0x400dab9e` and `0x400dac80`).
pub const MIDI_CC: u32 = 0;
pub const MIDI_NRPN: u32 = 1;

/// The table: the first reserved type, the rows of each type, the (type slot, row) of each reserved parameter row, the display of each shown parameter word.
#[repr(C)]
pub struct ExtTable {
    first: u32,
    types: [TypeRows; TYPES],
    by_param: [u16; PARAMS],
    shown: [Shown; PARAMS],
}

impl ExtTable {
    pub const fn new() -> ExtTable {
        ExtTable {
            first: 0,
            types: [EMPTY_TYPE; TYPES],
            by_param: [NONE; PARAMS],
            shown: [NO_SHOWN; PARAMS],
        }
    }

    /// The number of the first reserved type: set at `start`, before any row.
    pub fn set_first(&mut self, first: u32) {
        self.first = first;
    }

    fn slot(&self, ty: u32) -> Option<usize> {
        let at = ty.checked_sub(self.first)? as usize;
        (at < TYPES).then_some(at)
    }

    /// The rows of type `ty` (empty for a type without extended rows).
    pub fn rows(&self, ty: u32) -> &[Row] {
        match self.slot(ty) {
            Some(at) => &self.types[at].rows[..self.types[at].count as usize],
            None => &[],
        }
    }

    /// Row `e` of type `ty`, shown by reserved parameter row `param` (code `code`). Rows of a type come in order from 0; `Err` for a type outside the range, a row past
    /// `MAX` or out of order, or a parameter row past the table.
    pub fn add(
        &mut self,
        ty: u32,
        e: usize,
        mut row: Row,
        param: usize,
        code: u32,
    ) -> Result<(), ()> {
        let at = self.slot(ty).ok_or(())?;
        let t = &mut self.types[at];
        if e >= MAX || e != t.count as usize || param >= PARAMS || code > 0xffff {
            return Err(());
        }
        row.code = code as u16;
        t.rows[e] = row;
        t.count += 1;
        self.by_param[param] = ((at as u16) << 8 | e as u16) + 1;
        Ok(())
    }

    /// Text list `n` of type `ty`: `count` entries at `addr`, `len` bytes.
    pub fn set_list(
        &mut self,
        ty: u32,
        n: usize,
        addr: *const u8,
        len: u32,
        count: u32,
    ) -> Result<(), ()> {
        let at = self.slot(ty).ok_or(())?;
        let l = self.types[at].lists.get_mut(n).ok_or(())?;
        *l = (addr, len, count);
        Ok(())
    }

    /// Text list `n` of type `ty`, empty when there is none.
    ///
    /// # Safety
    /// The list's bytes are a loaded module's record block (`set_list`), valid until `remove`.
    pub unsafe fn list(&self, ty: u32, n: u8) -> List<'static> {
        let Some(at) = self.slot(ty) else {
            return List::empty();
        };
        match self.types[at].lists.get(n as usize) {
            Some(&(addr, len, count)) if !addr.is_null() => List::new(
                core::slice::from_raw_parts(addr, len as usize),
                count as usize,
            ),
            _ => List::empty(),
        }
    }

    /// The `DSP_MAP` record body of type `ty` (`record::dsp_*` reads it); `Err` for a type outside the range or a second map.
    pub fn set_dsp(&mut self, ty: u32, body: *const u8) -> Result<(), ()> {
        let at = self.slot(ty).ok_or(())?;
        let t = &mut self.types[at];
        if !t.dsp.is_null() {
            return Err(());
        }
        t.dsp = body;
        Ok(())
    }

    /// The `DSP_MAP` record body of type `ty`, null for none.
    pub fn dsp(&self, ty: u32) -> *const u8 {
        self.slot(ty)
            .map_or(core::ptr::null(), |at| self.types[at].dsp)
    }

    /// Whether any loaded type has extended rows or a `DSP_MAP`: without one the per-block passes of vector 191 do nothing, so a set of stock and SDK machines
    /// keeps the stock interrupt's timing (finding 190 §2).
    pub fn any(&self) -> bool {
        self.types.iter().any(|t| t.count != 0 || !t.dsp.is_null())
    }

    /// A knob page of type `ty` binds the track's stock TUNE.
    pub fn set_stock_tune(&mut self, ty: u32) {
        if let Some(at) = self.slot(ty) {
            self.types[at].tune = 1;
        }
    }

    /// Whether type `ty` plays the track's stock TUNE word: a type with a `DSP_MAP` and no knob on the stock TUNE has no TUNE row, so the block pass holds the word
    /// at its centre (finding 187 §3: the DT2 dispatch adds it to the pitch of every machine). True for every other type.
    pub fn stock_tune(&self, ty: u32) -> bool {
        self.slot(ty)
            .is_none_or(|at| self.types[at].dsp.is_null() || self.types[at].tune != 0)
    }

    /// Parameter word of type `ty` on reserved parameter row `param` (code `code`) shows its value with `format` (and list `list`, `NO_LIST`: none) up to `max`, and
    /// answers the MIDI numbers of `ctl`. `Err` for a type outside the range, a parameter row past the table, or more than `SHOWS` words of the type.
    pub fn show_param(
        &mut self,
        ty: u32,
        param: usize,
        code: u32,
        format: Format,
        list: u8,
        max: i32,
        ctl: Ctl,
    ) -> Result<(), ()> {
        let at = self.slot(ty).ok_or(())?;
        if param >= PARAMS || code > 0xffff {
            return Err(());
        }
        let free = self.types[at]
            .shows
            .iter_mut()
            .find(|s| s.0 == 0)
            .ok_or(())?;
        *free = (code as u16, ctl);
        self.shown[param] = Shown {
            format,
            list: list.wrapping_add(1),
            slot: at as u8 + 1,
            max,
        };
        Ok(())
    }

    /// How reserved parameter row `param` shows a value: the format of its extended row or of its shown parameter word, the list it takes and the maximum.
    ///
    /// # Safety
    /// As `list`.
    pub unsafe fn format_of(&self, param: usize) -> Option<(Format, List<'static>, i32)> {
        let (ty, format, list, max) = match self.of_param(param) {
            Some((ty, e)) => {
                let row = self.rows(ty).get(e)?;
                (ty, row.format(), row.list(), row.max())
            }
            None => {
                let s = self.shown.get(param)?;
                let slot = s.slot.checked_sub(1)?;
                (
                    self.first + slot as u32,
                    s.format,
                    s.list.wrapping_sub(1),
                    s.max,
                )
            }
        };
        let l = if format.wants_list() {
            self.list(ty, list)
        } else {
            List::empty()
        };
        Some((format, l, max))
    }

    /// The parameter code of type `ty` that MIDI number `number` of `kind` (`MIDI_CC`, `MIDI_NRPN`) names: an extended row's or a shown parameter word's; 0 for none.
    pub fn midi_code(&self, ty: u32, kind: u32, number: u32) -> u32 {
        let Some(at) = self.slot(ty) else {
            return 0;
        };
        let hit = |c: Ctl| {
            let n = if kind == MIDI_CC { c.cc() } else { c.nrpn() };
            n == Some(number)
        };
        let t = &self.types[at];
        for r in &t.rows[..t.count as usize] {
            if hit(r.ctl) {
                return r.code();
            }
        }
        for s in &t.shows {
            if s.0 != 0 && hit(s.1) {
                return s.0 as u32;
            }
        }
        0
    }

    /// The type and row that reserved parameter row `param` shows.
    pub fn of_param(&self, param: usize) -> Option<(u32, usize)> {
        let v = *self.by_param.get(param)?;
        let v = v.checked_sub(1)?;
        Some((self.first + (v >> 8) as u32, (v & 0xff) as usize))
    }

    /// Takes the rows and lists of type `ty` back (its module went down).
    pub fn remove(&mut self, ty: u32) {
        let Some(at) = self.slot(ty) else {
            return;
        };
        // SAFETY: every field of `TypeRows` is a number or a raw pointer, and all zero is `EMPTY_TYPE` (no rows, `NO_LIST`, no lists, no shown words); a write of the
        // constant would put a copy of it (1.5 KB) in the service file.
        unsafe { core::ptr::write_bytes(&mut self.types[at] as *mut TypeRows, 0, 1) };
        for p in self.by_param.iter_mut() {
            if *p != NONE && ((*p - 1) >> 8) as usize == at {
                *p = NONE;
            }
        }
        for s in self.shown.iter_mut() {
            if s.slot as usize == at + 1 {
                *s = NO_SHOWN;
            }
        }
    }
}

impl Default for ExtTable {
    fn default() -> Self {
        Self::new()
    }
}

#[no_mangle]
pub static mut DKRT_EXT: ExtTable = ExtTable::new();

/// The table. The owner writes it in the UI task at `attach`, `detach` and `start`; the hooks only read it.
pub fn table() -> &'static mut ExtTable {
    unsafe { &mut *addr_of_mut!(DKRT_EXT) }
}

#[cfg(test)]
mod tests;
