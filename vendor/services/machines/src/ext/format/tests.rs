use super::*;
use std::string::String;

fn show(f: Format, v: i32, max: i32, list: List<'_>) -> String {
    let mut buf = [0xffu8; 24];
    let n = f.render(v, max, list, &mut buf);
    assert_eq!(buf[n], 0, "NUL-terminated");
    String::from_utf8(buf[..n].to_vec()).unwrap()
}

fn num(f: Format, v: i32) -> String {
    show(f, v, 0x7f00, List::empty())
}

const PHRT: &[u8] = b"OFF\0ALL\0C\0A+B1+B2\0A+B2\0";

#[test]
fn text_rows_can_select_different_slices_of_one_list() {
    let list = List::new(b"OFF\0ON\0SIN\0TRI\0", 4);
    assert_eq!(show(Format::new(class::TEXT, 0, 0), 0, 0x100, list), "OFF");
    let wave = Format::new(class::TEXT, 0, 2);
    assert_eq!(show(wave, 0, 0x100, list), "SIN");
    assert_eq!(show(wave, 0x100, 0x100, list), "TRI");
    let last = Format::new(class::TEXT, 0, i32::MAX);
    assert_eq!(show(last, 0x100, 0x100, list), "TRI");
}

#[test]
fn integers_shift_the_raw_value_and_add_the_argument() {
    let algo = Format::new(class::INT, 0, 1);
    assert_eq!(num(algo, 0), "1");
    assert_eq!(num(algo, 0x700), "8");
    let plain = Format::new(class::INT, 0, 0);
    assert_eq!(num(plain, 0x7f00), "127");
    assert_eq!(num(plain, 0x5b00), "91");
}

#[test]
fn signed_values_are_centred_on_the_argument() {
    let mix = Format::new(class::SIGNED, flag::SIGN, 0x4000);
    assert_eq!(num(mix, 0), "-64");
    assert_eq!(num(mix, 0x4000), "0");
    assert_eq!(num(mix, 0x7f00), "+63");
    assert_eq!(
        num(Format::new(class::SIGNED, 0, 0x4000), 0x4100),
        "1",
        "no plus without the flag"
    );
}

#[test]
fn two_decimals_show_the_low_byte_in_hundredths() {
    let harm = Format::new(class::DEC2, flag::SIGN, 0x3f00);
    assert_eq!(num(harm, 0x3f00), "0.00");
    assert_eq!(num(harm, 0x5900), "+26.00");
    assert_eq!(num(harm, 0x2500), "-26.00");
    assert_eq!(num(harm, 0x3f80), "+0.50");
    let dtun = Format::new(class::DEC2, 0, 0);
    assert_eq!(num(dtun, 0x7f00), "127.00");
    assert_eq!(num(dtun, 0x0140), "1.25");
    let tune = Format::new(class::DEC2, flag::SIGN, 0x4000);
    assert_eq!(num(tune, 0x400), "-60.00");
    assert_eq!(num(tune, 0x7c00), "+60.00");
}

#[test]
fn a_value_just_above_zero_shows_the_smallest_decimal_as_the_digitone_does() {
    let dec2 = Format::new(class::DEC2, 0, 0);
    let dec1 = Format::new(class::DEC1, 0, 0);
    assert_eq!(num(dec2, 0), "0.00");
    assert_eq!(num(dec2, 1), "0.01", "1 raw is 0.39 hundredths");
    assert_eq!(num(dec2, 7), "0.02");
    assert_eq!(
        num(dec2, 0x101),
        "1.00",
        "past 7 raw the hundredths are the plain ones"
    );
    assert_eq!(num(dec1, 7), "0.1");
    assert_eq!(num(dec1, 8), "0.0");
    assert_eq!(num(Format::new(class::DEC2, 0, 0x3f00), 0x3eff), "-0.01");
}

#[test]
fn one_decimal_shows_inf_at_the_maximum_when_flagged() {
    let dec = Format::new(class::DEC1, flag::INF, 0);
    assert_eq!(show(dec, 0x7f00, 0x7f00, List::empty()), "INF");
    assert_eq!(show(dec, 0x4080, 0x7f00, List::empty()), "64.5");
    assert_eq!(
        show(
            Format::new(class::DEC1, 0, 0),
            0x7f00,
            0x7f00,
            List::empty()
        ),
        "127.0"
    );
}

#[test]
fn two_decimals_show_inf_at_the_maximum_when_flagged() {
    // the FM DRUM decays (finding 180 N4): two decimals below INF
    let dec = Format::new(class::DEC2, flag::INF, 0);
    assert_eq!(show(dec, 0x7f00, 0x7f00, List::empty()), "INF");
    assert_eq!(show(dec, 0x7e40, 0x7f00, List::empty()), "126.25");
}

#[test]
fn switches_and_text_lists() {
    let onoff = Format::new(class::ONOFF, 0, 0);
    assert_eq!(num(onoff, 0), "OFF");
    assert_eq!(num(onoff, 0x100), "ON");
    let list = List::new(PHRT, 5);
    let phrt = Format::new(class::TEXT, 0, 0);
    assert_eq!(show(phrt, 0x100, 0x400, list), "ALL");
    assert_eq!(show(phrt, 0x400, 0x400, list), "A+B2");
    assert_eq!(
        show(phrt, 0x900, 0x400, list),
        "A+B2",
        "clamped to the list"
    );
    assert_eq!(show(phrt, 0, 0x400, List::empty()), "?", "a missing list");
}

#[test]
fn a_pair_shows_the_fast_hand_first() {
    // a list of 19 entries: "r0" .. "r18"
    let mut bytes = std::vec::Vec::new();
    for i in 0..19 {
        bytes.extend_from_slice(std::format!("r{i}").as_bytes());
        bytes.push(0);
    }
    let list = List::new(&bytes, 19);
    let pair = Format::new(class::PAIR, 0, 0);
    // raw 120: i = 60 = 3 * 19 + 3
    assert_eq!(show(pair, 120, 720, list), "r3/r3");
    // raw 2: i = 1, the fast hand moves
    assert_eq!(show(pair, 2, 720, list), "r1/r0");
    assert_eq!(show(pair, 720, 720, list), "r18/r18");
}

#[test]
fn thousandths_of_the_offsets() {
    let off = Format::new(class::MILLI, flag::SIGN, 0);
    assert_eq!(num(off, 0), "-1.000");
    assert_eq!(num(off, 0x4000), "0.000");
    assert_eq!(num(off, 0x7ffe), "+0.999");
    assert_eq!(num(off, 0x2000), "-0.500");
}

#[test]
fn the_drum_ratio_in_thousandths() {
    let ratio = Format::new(class::RATIO, 0, 0);
    assert_eq!(num(ratio, 0x200), "0.500");
    assert_eq!(num(ratio, 1024), "1.0", "a whole number");
    // N = 12346: ten and up shows two decimals
    let v = ((12345i64 << 15) / 0x7cff + 1) as i32;
    assert_eq!(num(ratio, v), "12.34");
}

#[test]
fn a_short_buffer_is_cut_and_still_terminated() {
    let mut buf = [0xffu8; 4];
    let n = Format::new(class::DEC2, flag::SIGN, 0x3f00).render(
        0x5900,
        0x7f00,
        List::empty(),
        &mut buf,
    );
    assert_eq!(&buf[..=n], b"+26\0");
}

#[test]
fn a_list_is_valid_with_its_count_of_printable_entries() {
    assert!(List::new(PHRT, 5).valid());
    assert!(!List::new(PHRT, 6).valid(), "one more than it holds");
    assert!(!List::new(b"A\0\0B\0", 3).valid(), "an empty entry");
    assert!(!List::new(b"TOO LONG TEXT\0", 1).valid());
    assert!(!List::new(b"", 0).valid());
}
