//! The load check of the extended rows, text lists and knob pages of a `register` section (part of the `RECORDS` step): each record's bytes (`record::body_ok`), a machine
//! of the file for each, rows of a machine in order from 0 and at most `MAX`, one list of each number, a list for every row that shows one, the pages of a machine one
//! count and every index once, no callback page beside them, and bindings that name a parameter of the file or a row of the machine; a shown parameter word is a
//! parameter of the file, shown once, with a list the machine has; a machine has at most one DSP map, whose row sources name its rows. A device without the hooks (a registry with page rows, or without the slot map of a machine-row
//! registry) refuses the records.
use super::record::{self, BIND_EXT, BIND_PARAM, ENCODERS};
use super::slab::MAX;
use super::table::SHOWS;
use super::table::{LISTS, NO_LIST};
use crate::native_page::record as native;
use crate::registry::MAX_MACH;
use dkrt_abi::mem::{iw, rd32};
use dkrt_abi::registry::each;
use dkrt_sdk::records::{
    KIND_DSP_MAP, KIND_EXT_ROWS, KIND_EXT_TEXT, KIND_KNOB_PAGE, KIND_MACHINE, KIND_PARAM,
    KIND_PARAM_SHOW,
};
use dkrt_sdk::*;
use dkrt_svc_rows::rows_info::w;

/// The extended rows of the section (the sum of the rows records' counts): each takes a reserved parameter row.
///
/// # Safety
/// `reg` is a section the registry walker checked.
pub unsafe fn rows_of(reg: *const u8) -> u32 {
    let mut n = 0;
    each(reg, |kind, b| {
        if kind == KIND_EXT_ROWS {
            n += record::rows_span(b).1 as u32;
        }
    });
    n
}

/// What one machine of the file has: its key, the rows so far, the lists, the page count and the pages seen.
#[derive(Clone, Copy, Default)]
struct Seen {
    key: u32,
    rows: usize,
    lists: u8,
    count: u32,
    pages: u8,
    native: bool,
    shows: usize,
    dsp: bool,
}

/// The check. OK, or the refusal.
///
/// # Safety
/// `reg` is a section the registry walker checked; `inf` is the registry's table.
pub unsafe fn check(reg: *const u8, inf: *const u32) -> i32 {
    let mut any = false;
    let mut bad = false;
    each(reg, |kind, b| {
        if record::is_kind(kind) {
            any = true;
            bad |= !record::body_ok(kind, b);
        }
    });
    if !any {
        return OK;
    }
    if bad || iw(inf, w::PG_ROWS) != 0 || iw(inf, w::SLOTMAP) == 0 {
        return E_FORMAT;
    }
    let mut seen = [Seen::default(); MAX_MACH];
    let mut nm = 0;
    let mut np = 0u32;
    each(reg, |kind, b| {
        if kind == KIND_MACHINE && nm < MAX_MACH {
            seen[nm].key = rd32(b);
            nm += 1;
        } else if kind == KIND_PARAM {
            np += 1;
        }
    });
    let find = |key: u32, seen: &[Seen; MAX_MACH]| seen[..nm].iter().position(|m| m.key == key);
    // native pages of a machine
    each(reg, |kind, b| {
        if native::is_kind(kind) {
            if let Some(m) = find(rd32(b.add(4)), &seen) {
                seen[m].native = true;
            }
        }
    });
    // rows in order, lists once, pages once with one count
    each(reg, |kind, b| {
        if bad || !record::is_kind(kind) {
            return;
        }
        let Some(m) = find(record::machine(b), &seen) else {
            bad = true;
            return;
        };
        let at = &mut seen[m];
        if kind == KIND_EXT_ROWS {
            let (first, count) = record::rows_span(b);
            bad |= first != at.rows || first + count > MAX;
            at.rows = first + count;
        } else if kind == KIND_EXT_TEXT {
            let (n, _, _) = record::text(b);
            bad |= at.lists & 1 << n != 0;
            at.lists |= 1 << n;
        } else if kind == KIND_PARAM_SHOW {
            at.shows += record::shows(b);
            bad |= at.shows > SHOWS;
        } else if kind == KIND_DSP_MAP {
            bad |= at.dsp;
            at.dsp = true;
        } else {
            let (index, count) = record::page(b);
            bad |= at.native || (at.count != 0 && at.count != count) || at.pages & 1 << index != 0;
            at.count = count;
            at.pages |= 1 << index;
        }
    });
    if bad {
        return E_FORMAT;
    }
    // every page of a count, a list for each row that shows one, bindings that name what exists
    for m in &seen[..nm] {
        if m.count != 0 && m.pages as u32 != (1u32 << m.count) - 1 {
            return E_FORMAT;
        }
    }
    let mut shown = 0u64; // the parameters of the file shown so far (a file has fewer than 64)
    each(reg, |kind, b| {
        if bad {
            return;
        }
        if !record::is_kind(kind) {
            return;
        }
        let Some(m) = find(record::machine(b), &seen) else {
            return;
        };
        if kind == KIND_EXT_ROWS {
            let (_, count) = record::rows_span(b);
            for i in 0..count {
                let list = record::row(b, i).list();
                bad |=
                    list != NO_LIST && ((list as usize) >= LISTS || seen[m].lists & 1 << list == 0);
            }
        } else if kind == KIND_PARAM_SHOW {
            for i in 0..record::shows(b) {
                let (p, _, list, _) = record::show(b, i);
                bad |= p >= np
                    || (p < 64 && shown >> p & 1 != 0)
                    || (list != NO_LIST && seen[m].lists & 1 << list == 0);
                if p < 64 {
                    shown |= 1u64 << p;
                }
            }
        } else if kind == KIND_DSP_MAP {
            // an extended row a source names is a row of the machine
            let (count, _, src) = record::dsp(b);
            for k in 0..count {
                let s = *src.add(k) as usize;
                bad |= s >= 1 && s <= MAX && s > seen[m].rows;
            }
        } else if kind == KIND_KNOB_PAGE {
            for e in 0..ENCODERS {
                let (k, v) = record::binding(b, e);
                bad |=
                    (k == BIND_PARAM && v >= np) || (k == BIND_EXT && v as usize >= seen[m].rows);
            }
        }
    });
    if bad {
        E_FORMAT
    } else {
        OK
    }
}

#[cfg(test)]
mod tests;
