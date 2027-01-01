//! The extended rows and knob pages of a module, at `attach`: each row takes a reserved parameter row (a parameter table row whose mirror index is `0x47 + e`, with the
//! row's formatter thunk, its CC and NRPN, its fine flag and, for a `MOD` row, the LFO destination mask), the text lists stay in the module's record block, a shown
//! parameter word gets the formatter thunk, CC and NRPN of its own parameter row, and each knob page is registered in the page table with the codes of its encoders.
//! The load check (`check`) has refused every record this could not apply.
use super::ctl::Ctl;
use super::record::{self, BIND_EXT, BIND_PARAM, BIND_STOCK, ENCODERS, STOCK_TUNE, TITLE};
use super::slab::FIRST;
use super::table::table;
use crate::native_page::PageTable;
use crate::registry::{copy_text, MAX_PARAM};
use dkrt_abi::core_api::CoreApi;
use dkrt_abi::mem::iw;
use dkrt_abi::provider::Consumer;
use dkrt_sdk::records::{
    KIND_DSP_MAP, KIND_EXT_ROWS, KIND_EXT_TEXT, KIND_KNOB_PAGE, KIND_PARAM_SHOW,
};
use dkrt_sdk::*;
use dkrt_svc_rows::rows_info::{w, RegState};

/// The parameter table words of a row: mirror index, maximum, fine flag (`+0x14`, a boolean), CC (`+0x18`: CC << 16 | second CC, -1: none), NRPN (`+0x1c`,
/// `msb << 7 | lsb`, -1: none), LFO destination mask (`+0x24`, finding 162), formatter (`+0x34`).
const ROW_MIRROR: u32 = 4;
const ROW_MAX: u32 = 0xc;
const ROW_FINE: u32 = 0x14;
const ROW_CC: u32 = 0x18;
const ROW_NRPN: u32 = 0x1c;
const ROW_MASK: u32 = 0x24;
const ROW_FORMAT: u32 = 0x34;
/// Every LFO may name the row (finding 162).
const LFO_DEST_ALL: u32 = 0x1e00;

/// The CC and NRPN words of the parameter row at `at` from `ctl`.
///
/// # Safety
/// `at` is a row of the parameter table.
unsafe fn write_midi<C: CoreApi>(core: &C, at: u32, ctl: Ctl) {
    let (cc, nrpn) = ctl.table_words();
    core.wr(at + ROW_CC, cc);
    core.wr(at + ROW_NRPN, nrpn);
}
/// The template words of the builder profile (`rows_info` words 81 ..): encoder, then on/off at 3.
const TPL_ENCODER: usize = 0;
const TPL_ONOFF: usize = 3;

/// The address of the formatter thunk of reserved parameter row `k` (`mf_fmt_thunks` of the service file's hooks: one BSR.S per row); 0 on a host build.
pub fn thunk(k: usize) -> u32 {
    #[cfg(target_arch = "m68k")]
    {
        extern "C" {
            static mf_fmt_thunks: u8;
        }
        unsafe { core::ptr::addr_of!(mf_fmt_thunks) as u32 + THUNK_BYTES * k as u32 }
    }
    #[cfg(not(target_arch = "m68k"))]
    {
        let _ = k;
        0
    }
}
/// The bytes of one thunk.
pub const THUNK_BYTES: u32 = 2;

/// Fill the rows, lists and knob pages of `consumer` (module record `owner`), after its parameters (`codes`: the file's parameter `i` has code `codes[i]`).
///
/// # Safety
/// `consumer` holds a checked section; `inf` is the registry's table.
pub(crate) unsafe fn fill<C: CoreApi>(
    core: &C,
    consumer: &Consumer<'_>,
    inf: *const u32,
    s: &mut RegState,
    codes: &[u32],
    pages: &mut PageTable,
) -> i32 {
    let owner = consumer.id().get();
    let t = table();
    let table_base = iw(inf, w::P_TABLE);
    let row_size = iw(inf, w::PF_SIZE);
    for body in consumer.records(KIND_EXT_ROWS) {
        let b = body.as_ptr();
        let ty = crate::assign::resolve(core, record::machine(b));
        let (first, count) = record::rows_span(b);
        for i in 0..count {
            let mut k = 0;
            while k < MAX_PARAM && s.param_owner[k] != 0 {
                k += 1;
            }
            if k == MAX_PARAM {
                return E_FORMAT; // cannot happen after `check`
            }
            let row = record::row(b, i);
            let code = iw(inf, w::P_DYN0) + k as u32;
            if t.add(ty, first + i, row, k, code).is_err() {
                return E_FORMAT; // cannot happen after `check`
            }
            s.param_owner[k] = owner;
            let (name, short) = record::row_names(b, i);
            copy_text(s.s.param_name[k].as_mut_ptr(), name, record::NAME);
            copy_text(s.s.param_short[k].as_mut_ptr(), short, record::SHORT);
            let onoff = row.format().class() == super::format::class::ONOFF;
            let tpl = iw(inf, w::P_TPL + if onoff { TPL_ONOFF } else { TPL_ENCODER });
            dkrt_svc_rows::write_param_row(
                core,
                inf,
                code,
                tpl,
                0,
                row.min() as u32,
                row.max() as u32,
                row.def() as u32,
                s.s.param_name[k].as_ptr() as u32,
                s.s.param_short[k].as_ptr() as u32,
            );
            let at = table_base + code * row_size;
            let ctl = row.ctl();
            core.wr(at + ROW_MIRROR, FIRST + (first + i) as u32);
            write_midi(core, at, ctl);
            core.wr(at + ROW_FINE, ctl.fine() as u32);
            core.wr(at + ROW_MASK, if ctl.is_mod() { LFO_DEST_ALL } else { 0 });
            core.wr(at + ROW_FORMAT, thunk(k));
            // a row with the fine flag turns in the fine steps of the TUNE row, as the Digitone II's HARM, DTUN and RTOB classes (4 raw for 16 counts; finding
            // 186 §1.5): RTOB's 360 pairs are 2 raw apart, so a unit a step would leave all but three unreachable (finding 188 M5, 190)
            crate::step::apply_row(
                core,
                inf,
                k,
                if ctl.fine() {
                    &FINE
                } else {
                    &crate::step::STEP0
                },
            );
        }
    }
    for body in consumer.records(KIND_EXT_TEXT) {
        let b = body.as_ptr();
        let ty = crate::assign::resolve(core, record::machine(b));
        let (n, count, bytes) = record::text(b);
        if t.set_list(ty, n, bytes, record::TEXT_BYTES as u32, count)
            .is_err()
        {
            return E_FORMAT;
        }
    }
    for body in consumer.records(KIND_PARAM_SHOW) {
        let b = body.as_ptr();
        let ty = crate::assign::resolve(core, record::machine(b));
        for i in 0..record::shows(b) {
            let (p, format, list, ctl) = record::show(b, i);
            let Some(&code) = codes.get(p as usize) else {
                return E_FORMAT; // cannot happen after `check`
            };
            let k = code.wrapping_sub(iw(inf, w::P_DYN0)) as usize;
            let at = table_base + code * row_size;
            if t.show_param(ty, k, code, format, list, core.rd(at + ROW_MAX) as i32, ctl)
                .is_err()
            {
                return E_FORMAT;
            }
            write_midi(core, at, ctl);
            core.wr(at + ROW_FORMAT, thunk(k));
        }
    }
    for body in consumer.records(KIND_DSP_MAP) {
        let b = body.as_ptr();
        let ty = crate::assign::resolve(core, record::machine(b));
        if t.set_dsp(ty, b).is_err() {
            return E_FORMAT;
        }
    }
    for body in consumer.records(KIND_KNOB_PAGE) {
        let b = body.as_ptr();
        let ty = crate::assign::resolve(core, record::machine(b));
        let (index, count) = record::page(b);
        let rows = t.rows(ty);
        let mut tune = false;
        let mut page_codes = [0u32; ENCODERS];
        for (e, c) in page_codes.iter_mut().enumerate() {
            let (kind, v) = record::binding(b, e);
            *c = if kind == BIND_PARAM {
                codes.get(v as usize).copied().unwrap_or(0)
            } else if kind == BIND_EXT {
                rows.get(v as usize).map_or(0, |r| r.code())
            } else if kind == BIND_STOCK {
                tune |= v == STOCK_TUNE;
                iw(
                    inf,
                    if v == STOCK_TUNE {
                        w::P_TUNE
                    } else {
                        w::P_LEVEL_CODE
                    },
                )
            } else {
                0
            };
        }
        if tune {
            t.set_stock_tune(ty);
        }
        let title = core::slice::from_raw_parts(record::title(b), TITLE);
        if pages
            .register_knobs(ty, index, count, title, &page_codes, record::draw(b))
            .is_err()
        {
            return E_FORMAT;
        }
    }
    OK
}

/// The step of an extended row with the fine flag: no FUNC step, the TUNE row's fine encoder steps.
static FINE: crate::step::Step = crate::step::Step {
    fine: true,
    ..crate::step::STEP0
};
