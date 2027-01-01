use super::*;
use std::vec::Vec;

fn put(b: &mut [u8], at: usize, v: u32) {
    b[at..at + 4].copy_from_slice(&v.to_be_bytes());
}

fn text_at(b: &mut [u8], at: usize, t: &[u8]) {
    b[at..at + t.len()].copy_from_slice(t);
}

/// An `EXT_ROWS` body of `rows` (min, max, def, display word, argument) from row `first`.
pub(crate) fn rows_body(key: u32, first: u32, rows: &[(i32, i32, i32, u32, i32)]) -> Vec<u8> {
    let mut b = std::vec![0u8; body_len(KIND_EXT_ROWS).unwrap()];
    put(&mut b, 0, key);
    put(&mut b, 4, first);
    put(&mut b, 8, rows.len() as u32);
    for (i, &(min, max, def, d, arg)) in rows.iter().enumerate() {
        let r = 12 + ROW_BYTES * i;
        put(&mut b, r, min as u32);
        put(&mut b, r + 4, max as u32);
        put(&mut b, r + 8, def as u32);
        put(&mut b, r + 12, d);
        put(&mut b, r + 16, arg as u32);
        text_at(&mut b, r + 24, b"Row name");
        text_at(&mut b, r + 24 + NAME, b"ROW");
    }
    b
}

pub(crate) const NOLIST: u32 = (NO_LIST as u32) << 16;

#[test]
fn a_rows_record_reads_back_its_rows() {
    let b = rows_body(
        7,
        2,
        &[
            (0, 0x700, 0, NOLIST, 1),
            (0, 0x400, 0x100, (class::TEXT as u32) | 1 << 16, 0),
        ],
    );
    unsafe {
        assert!(body_ok(KIND_EXT_ROWS, b.as_ptr()));
        assert_eq!(machine(b.as_ptr()), 7);
        assert_eq!(rows_span(b.as_ptr()), (2, 2));
        let r = row(b.as_ptr(), 1);
        assert_eq!((r.min(), r.max(), r.def(), r.list()), (0, 0x400, 0x100, 1));
        assert!(r.format().wants_list());
    }
}

#[test]
fn a_rows_record_with_a_bad_field_is_refused() {
    let ok = (0, 0x7f00, 0, NOLIST, 0);
    let cases: [(&str, Vec<u8>); 8] = [
        ("no row", rows_body(7, 0, &[])),
        ("past row 50", rows_body(7, 50, &[ok, ok])),
        (
            "default outside",
            rows_body(7, 0, &[(0, 0x100, 0x200, NOLIST, 0)]),
        ),
        ("not s16", rows_body(7, 0, &[(0, 0x10000, 0, NOLIST, 0)])),
        (
            "unknown class",
            rows_body(7, 0, &[(0, 0x100, 0, NOLIST | 9, 0)]),
        ),
        (
            "unknown flag",
            rows_body(7, 0, &[(0, 0x100, 0, NOLIST | 4 << 8, 0)]),
        ),
        (
            "a list for a number",
            rows_body(7, 0, &[(0, 0x100, 0, 0, 0)]),
        ),
        (
            "text without a list",
            rows_body(7, 0, &[(0, 0x100, 0, NOLIST | class::TEXT as u32, 0)]),
        ),
    ];
    for (what, b) in cases {
        assert!(!unsafe { body_ok(KIND_EXT_ROWS, b.as_ptr()) }, "{what}");
    }
    let mut b = rows_body(7, 0, &[ok]);
    b[12 + ROW_BYTES + 3] = 1;
    assert!(
        !unsafe { body_ok(KIND_EXT_ROWS, b.as_ptr()) },
        "an unused row that is not zero"
    );
    let mut b = rows_body(7, 0, &[ok]);
    b[12 + 24] = 0;
    assert!(
        !unsafe { body_ok(KIND_EXT_ROWS, b.as_ptr()) },
        "an empty name"
    );
}

/// An `EXT_TEXT` body: list `n` of machine `key` with the entries of `texts` (NUL-separated, `count` of them).
pub(crate) fn text_body(key: u32, n: u32, count: u32, texts: &[u8]) -> Vec<u8> {
    let mut b = std::vec![0u8; body_len(KIND_EXT_TEXT).unwrap()];
    put(&mut b, 0, key);
    put(&mut b, 4, n);
    put(&mut b, 8, count);
    text_at(&mut b, 12, texts);
    b
}

#[test]
fn a_text_record_holds_its_count_of_entries() {
    let mut b = text_body(7, 3, 2, b"1/2\0ON\0");
    assert!(unsafe { body_ok(KIND_EXT_TEXT, b.as_ptr()) });
    put(&mut b, 8, 3);
    assert!(
        !unsafe { body_ok(KIND_EXT_TEXT, b.as_ptr()) },
        "three entries named, two there"
    );
    put(&mut b, 8, 2);
    put(&mut b, 4, LISTS as u32);
    assert!(
        !unsafe { body_ok(KIND_EXT_TEXT, b.as_ptr()) },
        "list number past the lists"
    );
}

pub(crate) fn page_body(index: u32, count: u32, bindings: [(u32, u32); 8]) -> Vec<u8> {
    page_of(7, index, count, bindings)
}

/// A `KNOB_PAGE` body of machine `key`.
pub(crate) fn page_of(key: u32, index: u32, count: u32, bindings: [(u32, u32); 8]) -> Vec<u8> {
    let mut b = std::vec![0u8; body_len(KIND_KNOB_PAGE).unwrap()];
    put(&mut b, 0, key);
    put(&mut b, 4, index);
    put(&mut b, 8, count);
    text_at(&mut b, 16, b"SYN1");
    for (i, (k, v)) in bindings.iter().enumerate() {
        put(&mut b, 16 + TITLE + 4 * i, k << 24 | v);
    }
    b
}

#[test]
fn a_knob_page_names_its_index_count_and_bindings() {
    let mut bind = [(0, 0); 8];
    bind[0] = (BIND_PARAM, 1);
    bind[7] = (BIND_EXT, 50);
    let b = page_body(4, 5, bind);
    unsafe {
        assert!(body_ok(KIND_KNOB_PAGE, b.as_ptr()));
        assert_eq!(page(b.as_ptr()), (4, 5));
        assert_eq!(binding(b.as_ptr(), 7), (BIND_EXT, 50));
        assert_eq!(binding(b.as_ptr(), 3), (BIND_NONE, 0));
    }
    for (what, b) in [
        ("index past the count", page_body(4, 4, bind)),
        ("six pages", page_body(0, 6, bind)),
        ("no page", page_body(0, 0, bind)),
    ] {
        assert!(!unsafe { body_ok(KIND_KNOB_PAGE, b.as_ptr()) }, "{what}");
    }
    bind[2] = (BIND_EXT, 51);
    assert!(
        !unsafe { body_ok(KIND_KNOB_PAGE, page_body(0, 1, bind).as_ptr()) },
        "row 51"
    );
    bind[2] = (3, 0);
    assert!(
        !unsafe { body_ok(KIND_KNOB_PAGE, page_body(0, 1, bind).as_ptr()) },
        "unknown kind"
    );
}

#[test]
fn a_knob_overlay_callback_must_be_aligned_and_inside_the_owners_image() {
    let mut reg = [0; 16 + LEN_KNOB_PAGE as usize];
    put(&mut reg, 12, 1);
    put(&mut reg, 16, KIND_KNOB_PAGE);
    put(&mut reg, 20, LEN_KNOB_PAGE);
    reg[24..].copy_from_slice(&page_body(0, 1, [(0, 0); 8]));
    for (address, aligned, inside) in [
        (0, true, true),
        (0x0ffe, true, false),
        (0x1002, true, true),
        (0x1003, false, true),
        (0x1020, true, false),
    ] {
        put(&mut reg, 24 + 12, address);
        unsafe {
            assert_eq!(body_ok(KIND_KNOB_PAGE, reg.as_ptr().add(24)), aligned);
            assert_eq!(draws_in_image(reg.as_ptr(), 0x1000, 0x20), inside);
        }
    }
}

#[test]
fn a_row_reads_back_its_control_word_and_a_bad_one_is_refused() {
    let mut b = rows_body(7, 0, &[(0, 0x7f00, 0, NOLIST, 0)]);
    // DK_EXT_C_CC(38) | DK_EXT_C_NRPN(1, 97) | DK_EXT_C_MOD
    put(
        &mut b,
        12 + 20,
        (0x80 | 38) | (0x8000 | 1 << 7 | 97) << 8 | 1 << 24,
    );
    unsafe {
        assert!(body_ok(KIND_EXT_ROWS, b.as_ptr()));
        let c = row(b.as_ptr(), 0).ctl();
        assert_eq!((c.cc(), c.nrpn(), c.is_mod()), (Some(38), Some(225), true));
    }
    put(&mut b, 12 + 20, 1 << 30);
    assert!(
        !unsafe { body_ok(KIND_EXT_ROWS, b.as_ptr()) },
        "an unknown control bit"
    );
}

#[test]
fn a_knob_page_binds_the_stock_tune_and_level_only() {
    let mut bind = [(0, 0); 8];
    bind[0] = (BIND_STOCK, STOCK_TUNE);
    bind[1] = (BIND_STOCK, STOCK_LEVEL);
    assert!(unsafe { body_ok(KIND_KNOB_PAGE, page_body(0, 1, bind).as_ptr()) });
    bind[1] = (BIND_STOCK, 3);
    assert!(
        !unsafe { body_ok(KIND_KNOB_PAGE, page_body(0, 1, bind).as_ptr()) },
        "the SAMPLE knob is no knob page's"
    );
}

/// A `PARAM_SHOW` body of machine `key`: entries (parameter, display word, argument, control word).
pub(crate) fn show_body(key: u32, entries: &[(u32, u32, i32, u32)]) -> Vec<u8> {
    let mut b = std::vec![0u8; body_len(KIND_PARAM_SHOW).unwrap()];
    put(&mut b, 0, key);
    put(&mut b, 4, entries.len() as u32);
    for (i, &(p, d, arg, ctl)) in entries.iter().enumerate() {
        let at = 8 + 16 * i;
        put(&mut b, at, p);
        put(&mut b, at + 4, d);
        put(&mut b, at + 8, arg as u32);
        put(&mut b, at + 12, ctl);
    }
    b
}

#[test]
fn a_show_record_reads_back_its_words_and_refuses_a_bad_one() {
    let harm = (0, class::DEC2 as u32 | 1 << 8 | NOLIST, 0x3f00, 0x80 | 44);
    let b = show_body(7, &[harm, (3, class::SIGNED as u32 | NOLIST, 0x4000, 0)]);
    unsafe {
        assert!(body_ok(KIND_PARAM_SHOW, b.as_ptr()));
        assert_eq!(shows(b.as_ptr()), 2);
        let (p, f, list, ctl) = show(b.as_ptr(), 0);
        assert_eq!(
            (p, f.class(), list, ctl.cc()),
            (0, class::DEC2, NO_LIST, Some(44))
        );
    }
    for (what, b) in [
        ("no entry", show_body(7, &[])),
        ("a bad class", show_body(7, &[(0, 9 | NOLIST, 0, 0)])),
        (
            "a text without a list",
            show_body(7, &[(0, class::TEXT as u32 | NOLIST, 0, 0)]),
        ),
        ("a bad control word", show_body(7, &[(0, NOLIST, 0, 5)])),
        (
            "a word marked without a knob",
            show_body(7, &[(0, NOLIST, 0, 1 << 26)]),
        ),
    ] {
        assert!(!unsafe { body_ok(KIND_PARAM_SHOW, b.as_ptr()) }, "{what}");
    }
}

/// A `DSP_MAP` body of machine `key`: the flags and the sources of the halfwords.
pub(crate) fn dsp_body(key: u32, flags: u32, src: &[u8]) -> Vec<u8> {
    let mut b = std::vec![0u8; body_len(KIND_DSP_MAP).unwrap()];
    put(&mut b, 0, key);
    put(&mut b, 4, src.len() as u32);
    put(&mut b, 8, flags);
    b[12..12 + src.len()].copy_from_slice(src);
    b
}

#[test]
fn a_dsp_map_reads_back_its_sources_and_refuses_a_bad_one() {
    let b = dsp_body(7, DSP_TEMPO, &[SRC_CENTRE, 1, 51, SRC_STOCK | 26, 0]);
    unsafe {
        assert!(body_ok(KIND_DSP_MAP, b.as_ptr()));
        let (count, flags, src) = dsp(b.as_ptr());
        assert_eq!((count, flags, *src.add(3)), (5, DSP_TEMPO, SRC_STOCK | 26));
    }
    let mut past = dsp_body(7, 0, &[1]);
    past[12 + 1] = 1; // a source past the count
    let cases: [(&str, Vec<u8>); 6] = [
        ("no halfword", dsp_body(7, 0, &[])),
        ("past 42 halfwords", dsp_body(7, 0, &[0; 43])),
        ("an unknown flag", dsp_body(7, 2, &[1])),
        ("past row 50", dsp_body(7, 0, &[52])),
        (
            "past the stock indexes",
            dsp_body(7, 0, &[SRC_STOCK | 0x47]),
        ),
        ("a source past the count", past),
    ];
    for (what, b) in cases {
        assert!(!unsafe { body_ok(KIND_DSP_MAP, b.as_ptr()) }, "{what}");
    }
}
