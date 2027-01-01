use super::*;
use crate::ext::format::class;
use crate::ext::record::tests::{page_of, rows_body, show_body, text_body, NOLIST};
use dkrt_sdk::records::*;
use std::vec::Vec;

type Rec = (u32, Vec<u8>);

fn section(recs: &[Rec]) -> Vec<u8> {
    let mut s = std::vec![0u8; 16];
    s[12..16].copy_from_slice(&(recs.len() as u32).to_be_bytes());
    for (kind, body) in recs {
        s.extend_from_slice(&kind.to_be_bytes());
        s.extend_from_slice(&(8 + body.len() as u32).to_be_bytes());
        s.extend_from_slice(body);
    }
    s
}

/// A machine-row registry with the slot map (the device of the hooks), or one with page rows.
fn info(pages: bool) -> Vec<u32> {
    let mut words = std::vec![0u32; 128];
    words[w::PG_ROWS] = pages as u32;
    words[w::SLOTMAP] = 0x4000_0000;
    words
}

fn machine(key: u32) -> Rec {
    let mut b = std::vec![0u8; LEN_MACHINE as usize - 8];
    b[..4].copy_from_slice(&key.to_be_bytes());
    (KIND_MACHINE, b)
}

fn param() -> Rec {
    (KIND_PARAM, std::vec![0u8; LEN_PARAM as usize - 8])
}

const N: (i32, i32, i32, u32, i32) = (0, 0x7f00, 0, NOLIST, 0);
const T: (i32, i32, i32, u32, i32) = (0, 0x400, 0, class::TEXT as u32 | 2 << 16, 0);

fn rows(key: u32, first: u32, n: usize) -> Rec {
    (KIND_EXT_ROWS, rows_body(key, first, &std::vec![N; n]))
}

fn page(key: u32, index: u32, count: u32, bind: &[(u32, u32)]) -> Rec {
    let mut b = [(0, 0); 8];
    b[..bind.len()].copy_from_slice(bind);
    (KIND_KNOB_PAGE, page_of(key, index, count, b))
}

fn run(recs: &[Rec], pages: bool) -> i32 {
    let (s, inf) = (section(recs), info(pages));
    unsafe { check(s.as_ptr(), inf.as_ptr()) }
}

/// The fixture's shape: one parameter, twelve rows in two records, a list, four pages.
fn good() -> Vec<Rec> {
    std::vec![
        machine(7),
        param(),
        rows(7, 0, 8),
        (KIND_EXT_ROWS, rows_body(7, 8, &[N, N, N, T])),
        (KIND_EXT_TEXT, text_body(7, 2, 3, b"A\0B\0C\0")),
        page(7, 0, 4, &[(BIND_PARAM, 0), (BIND_EXT, 0)]),
        page(7, 1, 4, &[(BIND_EXT, 11)]),
        page(7, 3, 4, &[]),
        page(7, 2, 4, &[(BIND_EXT, 4)]),
    ]
}

#[test]
fn a_machine_with_rows_lists_and_four_pages_passes_and_counts_its_rows() {
    let mut recs = good();
    assert_eq!(run(&recs, false), OK);
    recs.push((
        KIND_PARAM_SHOW,
        show_body(7, &[(0, class::TEXT as u32 | 2 << 16, 0, 0x80 | 44)]),
    ));
    assert_eq!(
        run(&recs, false),
        OK,
        "a shown parameter word with the machine's list"
    );
    assert_eq!(unsafe { rows_of(section(&recs).as_ptr()) }, 12);
    assert_eq!(
        run(&[machine(7), param()], true),
        OK,
        "no extended record: any device"
    );
}

#[test]
fn a_device_without_the_hooks_refuses_the_records() {
    assert_ne!(run(&good(), true), OK, "page rows");
    let (s, mut inf) = (section(&good()), info(false));
    inf[w::SLOTMAP] = 0;
    assert_ne!(
        unsafe { check(s.as_ptr(), inf.as_ptr()) },
        OK,
        "no slot map"
    );
}

#[test]
fn records_that_do_not_fit_together_are_refused() {
    let cases: Vec<(&str, Vec<Rec>)> = std::vec![
        ("rows of no machine", std::vec![machine(7), rows(8, 0, 1)]),
        ("rows out of order", std::vec![machine(7), rows(7, 1, 1)]),
        (
            "rows twice",
            std::vec![machine(7), rows(7, 0, 2), rows(7, 0, 2)]
        ),
        (
            "a row with no list",
            std::vec![machine(7), (KIND_EXT_ROWS, rows_body(7, 0, &[T]))]
        ),
        (
            "a list twice",
            std::vec![
                machine(7),
                (KIND_EXT_TEXT, text_body(7, 2, 1, b"A\0")),
                (KIND_EXT_TEXT, text_body(7, 2, 1, b"A\0"))
            ]
        ),
        ("a page missing", std::vec![machine(7), page(7, 0, 2, &[])]),
        (
            "a page twice",
            std::vec![machine(7), page(7, 0, 1, &[]), page(7, 0, 1, &[])]
        ),
        (
            "two counts",
            std::vec![machine(7), page(7, 0, 2, &[]), page(7, 1, 3, &[])]
        ),
        (
            "a parameter the file lacks",
            std::vec![machine(7), page(7, 0, 1, &[(BIND_PARAM, 0)])]
        ),
        (
            "a row the machine lacks",
            std::vec![machine(7), rows(7, 0, 2), page(7, 0, 1, &[(BIND_EXT, 2)])]
        ),
        (
            "a shown parameter the file lacks",
            std::vec![
                machine(7),
                param(),
                (KIND_PARAM_SHOW, show_body(7, &[(1, NOLIST, 0, 0)]))
            ]
        ),
        (
            "a parameter shown twice",
            std::vec![
                machine(7),
                param(),
                (KIND_PARAM_SHOW, show_body(7, &[(0, NOLIST, 0, 0)])),
                (KIND_PARAM_SHOW, show_body(7, &[(0, NOLIST, 0, 0)]))
            ]
        ),
        (
            "a shown parameter with a list the machine lacks",
            std::vec![
                machine(7),
                param(),
                (
                    KIND_PARAM_SHOW,
                    show_body(7, &[(0, class::TEXT as u32 | 1 << 16, 0, 0)])
                )
            ]
        ),
        (
            "a callback page beside knob pages",
            std::vec![
                machine(7),
                (dkrt_sdk::records::KIND_NATIVE_PAGE_V2, native(7)),
                page(7, 0, 1, &[])
            ]
        ),
    ];
    for (what, recs) in cases {
        assert_ne!(run(&recs, false), OK, "{what}");
    }
}

/// A native page record body of `owner` (the check reads only the owner word).
fn native(owner: u32) -> Vec<u8> {
    let mut b = std::vec![0u8; LEN_NATIVE_PAGE_V2 as usize - 8];
    b[4..8].copy_from_slice(&owner.to_be_bytes());
    b
}
