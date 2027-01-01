//! The five record kinds of the extended rows (generic records, `dk_record_add`; `<dk/page/ext.h>` writes them): `EXT_ROWS` (up to eight rows of one machine), `EXT_TEXT`
//! (a text list of a machine), `KNOB_PAGE` (one stock knob page of a machine) and `PARAM_SHOW` (the display and MIDI of up to eight parameter words of a machine) and `DSP_MAP` (the sources of a machine's DSP block, finding 184). Words are big endian. This file reads one body and says whether its bytes are a record of
//! the kind; what needs other records (the machine key, rows in order, the pages of a machine, a binding's row) is `check`.
use super::ctl::Ctl;
use super::format::{class, flag, Format, List};
use super::slab::MAX;
use super::table::{Row, LISTS, NO_LIST};
pub use crate::native_page::PAGES;
use crate::validate::text_ok;
use dkrt_abi::mem::rd32;
use dkrt_sdk::records::{
    KIND_DSP_MAP, KIND_EXT_ROWS, KIND_EXT_TEXT, KIND_KNOB_PAGE, KIND_PARAM_SHOW, LEN_DSP_MAP,
    LEN_EXT_ROWS, LEN_EXT_TEXT, LEN_KNOB_PAGE, LEN_PARAM_SHOW,
};

/// Rows in one `EXT_ROWS` record, the bytes of one row and of its names.
pub const ROWS_PER: usize = 8;
pub const ROW_BYTES: usize = 52;
pub const NAME: usize = 20;
pub const SHORT: usize = 8;
/// The bytes of an `EXT_TEXT` list and the most entries.
pub const TEXT_BYTES: usize = 244;
pub const TEXT_MAX_ENTRIES: u32 = 64;
/// The encoders of a page and the bytes of a page title.
pub const ENCODERS: usize = 8;
pub const TITLE: usize = 24;

/// The optional relocated draw callback of a knob page.
pub unsafe fn draw(b: *const u8) -> u32 {
    rd32(b.add(12))
}

/// The commit is the last pass with the addresses of both the checked records and the image that owns their callbacks.
///
/// # Safety
/// `reg` is null or a checked register section in the runtime's word-aligned arena.
pub unsafe fn draws_in_image(reg: *const u8, base: u32, size: u32) -> bool {
    if reg.is_null() {
        return true;
    }
    let word = |p: *const u8| {
        #[cfg(target_arch = "m68k")]
        {
            *p.cast::<u32>()
        }
        #[cfg(not(target_arch = "m68k"))]
        rd32(p)
    };
    let mut at = reg.add(16);
    for _ in 0..word(reg.add(12)) {
        if word(at) == KIND_KNOB_PAGE {
            let draw = word(at.add(8 + 12));
            if draw != 0 && draw.wrapping_sub(base) >= size {
                return false;
            }
        }
        at = at.add(word(at.add(4)) as usize);
    }
    true
}
/// Binding kinds of a knob page: none, a PARAM of the file (its index), an extended row (its number), a stock knob of the track (`STOCK_TUNE`, `STOCK_LEVEL`).
pub const BIND_NONE: u32 = 0;
pub const BIND_PARAM: u32 = 1;
pub const BIND_EXT: u32 = 2;
pub const BIND_STOCK: u32 = 3;
pub const STOCK_TUNE: u32 = 1;
pub const STOCK_LEVEL: u32 = 2;
/// Entries of a `PARAM_SHOW` record and the bytes of one.
pub const SHOW_PER: usize = 8;
const SHOW_BYTES: usize = 16;
/// A `DSP_MAP` record: the most halfwords, the source bytes, the flag of the tempo word; the sources (`<dk/page/ext.h>` `DK_DSP_SRC_*`).
pub const DSP_HALFWORDS: usize = 42;
const DSP_SRC_BYTES: usize = 64;
pub const DSP_TEMPO: u32 = 1;
pub const SRC_CENTRE: u8 = 0x40;
pub const SRC_STOCK: u8 = 0x80;
/// The last stock mirror index a source may name.
const STOCK_LAST: u8 = 0x46;

/// Whether `kind` is one of the four.
pub fn is_kind(kind: u32) -> bool {
    kind == KIND_EXT_ROWS
        || kind == KIND_EXT_TEXT
        || kind == KIND_KNOB_PAGE
        || kind == KIND_PARAM_SHOW
        || kind == KIND_DSP_MAP
}

/// The body length of `kind` (one of the three).
pub fn body_len(kind: u32) -> Option<usize> {
    let whole = if kind == KIND_EXT_ROWS {
        LEN_EXT_ROWS
    } else if kind == KIND_EXT_TEXT {
        LEN_EXT_TEXT
    } else if kind == KIND_KNOB_PAGE {
        LEN_KNOB_PAGE
    } else if kind == KIND_PARAM_SHOW {
        LEN_PARAM_SHOW
    } else if kind == KIND_DSP_MAP {
        LEN_DSP_MAP
    } else {
        return None;
    };
    Some(whole as usize - 8)
}

/// The machine key every one of the four starts with.
///
/// # Safety
/// `b` is a record body of one of the kinds.
pub unsafe fn machine(b: *const u8) -> u32 {
    rd32(b)
}

/// An `EXT_ROWS` body: the first row number and the count.
pub unsafe fn rows_span(b: *const u8) -> (usize, usize) {
    (rd32(b.add(4)) as usize, rd32(b.add(8)) as usize)
}

unsafe fn row_at(b: *const u8, i: usize) -> *const u8 {
    b.add(12 + ROW_BYTES * i)
}

/// Row `i` (0 to count - 1) of an `EXT_ROWS` body.
pub unsafe fn row(b: *const u8, i: usize) -> Row {
    let r = row_at(b, i);
    let d = rd32(r.add(12));
    let list = (d >> 16) as u8;
    Row::new(
        rd32(r) as i32,
        rd32(r.add(4)) as i32,
        rd32(r.add(8)) as i32,
        Format::new(d as u8, (d >> 8) as u8, rd32(r.add(16)) as i32),
        list,
    )
    .with_ctl(Ctl::new(rd32(r.add(20))))
}

/// The long and short name of row `i`.
pub unsafe fn row_names(b: *const u8, i: usize) -> (*const u8, *const u8) {
    let r = row_at(b, i);
    (r.add(24), r.add(24 + NAME))
}

/// An `EXT_TEXT` body: the list number, the entry count, the bytes.
pub unsafe fn text(b: *const u8) -> (usize, u32, *const u8) {
    (rd32(b.add(4)) as usize, rd32(b.add(8)), b.add(12))
}

/// A `KNOB_PAGE` body: the page index and the page count.
pub unsafe fn page(b: *const u8) -> (u32, u32) {
    (rd32(b.add(4)), rd32(b.add(8)))
}

/// The binding of encoder `i` of a `KNOB_PAGE` body: (kind, value).
pub unsafe fn binding(b: *const u8, i: usize) -> (u32, u32) {
    let v = rd32(b.add(16 + TITLE + 4 * i));
    (v >> 24, v & 0x00ff_ffff)
}

/// The title of a `KNOB_PAGE` body.
pub unsafe fn title(b: *const u8) -> *const u8 {
    b.add(16)
}

/// A `PARAM_SHOW` body: the entry count.
pub unsafe fn shows(b: *const u8) -> usize {
    rd32(b.add(4)) as usize
}

/// Entry `i` of a `PARAM_SHOW` body: the parameter index of the file, the format, the list (`NO_LIST`: none), the control word.
pub unsafe fn show(b: *const u8, i: usize) -> (u32, Format, u8, Ctl) {
    let p = b.add(8 + SHOW_BYTES * i);
    let d = rd32(p.add(4));
    (
        rd32(p),
        Format::new(d as u8, (d >> 8) as u8, rd32(p.add(8)) as i32),
        (d >> 16) as u8,
        Ctl::new(rd32(p.add(12))),
    )
}

/// A `DSP_MAP` body: the halfword count, the flags, the source bytes.
pub unsafe fn dsp(b: *const u8) -> (usize, u32, *const u8) {
    (rd32(b.add(4)) as usize, rd32(b.add(8)), b.add(12))
}

/// Whether source byte `s` is one (a row number below `MAX`, the constant or a stock mirror index).
fn src_ok(s: u8) -> bool {
    (s as usize) <= MAX || s == SRC_CENTRE || (s & SRC_STOCK != 0 && s & !SRC_STOCK <= STOCK_LAST)
}

/// Whether a display word (class | flags << 8 | list << 16) is one: a known class and flags, a list for exactly the classes that take one.
fn display_ok(d: u32) -> bool {
    let (cls, flags, list) = (d as u8, (d >> 8) as u8, (d >> 16) as u8);
    cls < class::COUNT
        && flags & !flag::ALL == 0
        && d >> 24 == 0
        && (list == NO_LIST || (list as usize) < LISTS)
        && Format::new(cls, flags, 0).wants_list() == (list != NO_LIST)
}

fn s16(v: i32) -> bool {
    (-0x8000..=0x7fff).contains(&v)
}

/// Whether the bytes of a body of `kind` (one of the three, `body_len` long) are a record of the kind.
///
/// # Safety
/// `b` holds `body_len(kind)` bytes.
pub unsafe fn body_ok(kind: u32, b: *const u8) -> bool {
    if kind == KIND_EXT_ROWS {
        let (first, count) = rows_span(b);
        if count == 0 || count > ROWS_PER || first >= MAX || first + count > MAX {
            return false;
        }
        for i in 0..ROWS_PER {
            let r = row_at(b, i);
            if i >= count {
                // an unused row is zero
                if (0..ROW_BYTES).any(|k| *r.add(k) != 0) {
                    return false;
                }
                continue;
            }
            let row = row(b, i);
            let (name, short) = row_names(b, i);
            if !s16(row.min())
                || !s16(row.max())
                || row.min() > row.max()
                || row.def() < row.min()
                || row.def() > row.max()
                || !display_ok(rd32(r.add(12)))
                || !row.ctl().valid()
                || !text_ok(name, NAME)
                || !text_ok(short, SHORT)
            {
                return false;
            }
        }
        true
    } else if kind == KIND_EXT_TEXT {
        let (n, count, bytes) = text(b);
        n < LISTS
            && count >= 1
            && count <= TEXT_MAX_ENTRIES
            && List::new(
                core::slice::from_raw_parts(bytes, TEXT_BYTES),
                count as usize,
            )
            .valid()
    } else if kind == KIND_KNOB_PAGE {
        let (index, count) = page(b);
        if count == 0
            || count > PAGES
            || index >= count
            || draw(b) & 1 != 0
            || !text_ok(title(b), TITLE)
        {
            return false;
        }
        (0..ENCODERS).all(|i| {
            let (k, v) = binding(b, i);
            (k == BIND_NONE && v == 0)
                || k == BIND_PARAM
                || (k == BIND_EXT && (v as usize) < MAX)
                || (k == BIND_STOCK && (v == STOCK_TUNE || v == STOCK_LEVEL))
        })
    } else if kind == KIND_PARAM_SHOW {
        let count = shows(b);
        if count == 0 || count > SHOW_PER {
            return false;
        }
        (0..SHOW_PER).all(|i| {
            let p = b.add(8 + SHOW_BYTES * i);
            if i >= count {
                return (0..SHOW_BYTES).all(|k| *p.add(k) == 0);
            }
            let (_, _, _, ctl) = show(b, i);
            display_ok(rd32(p.add(4))) && ctl.valid() && !ctl.nolock()
        })
    } else if kind == KIND_DSP_MAP {
        let (count, flags, src) = dsp(b);
        count >= 1
            && count <= DSP_HALFWORDS
            && flags & !DSP_TEMPO == 0
            && (0..DSP_SRC_BYTES).all(|k| {
                let s = *src.add(k);
                if k >= count {
                    s == 0
                } else {
                    src_ok(s)
                }
            })
    } else {
        false
    }
}

#[cfg(test)]
pub(crate) mod tests;
