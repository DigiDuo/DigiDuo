use super::*;
use crate::ext::format::class;

fn row(def: i32) -> Row {
    Row::new(0, 0x7f00, def, Format::new(class::INT, 0, 0), NO_LIST)
}

#[test]
fn rows_come_in_order_and_name_their_parameter_row() {
    let mut t = ExtTable::new();
    t.set_first(16);
    assert_eq!(t.add(18, 0, row(1), 5, 0x120), Ok(()));
    assert_eq!(t.add(18, 1, row(2), 6, 0x121), Ok(()));
    assert_eq!(t.add(18, 3, row(3), 7, 0x122), Err(()), "a gap");
    assert_eq!(
        t.add(15, 0, row(3), 7, 0x122),
        Err(()),
        "a type below the range"
    );
    assert_eq!(
        t.add(16 + TYPES as u32, 0, row(3), 7, 0x122),
        Err(()),
        "past the range"
    );
    assert_eq!(
        t.add(19, 0, row(3), PARAMS, 0x122),
        Err(()),
        "past the parameter rows"
    );
    let rows = t.rows(18);
    assert_eq!(rows.len(), 2);
    assert_eq!((rows[1].def(), rows[1].code()), (2, 0x121));
    assert_eq!(t.of_param(6), Some((18, 1)));
    assert_eq!(t.of_param(7), None);
    assert!(t.rows(17).is_empty());
}

#[test]
fn a_removed_type_gives_back_its_rows_lists_and_parameter_rows() {
    let mut t = ExtTable::new();
    t.set_first(16);
    let text = b"A\0B\0";
    t.add(18, 0, row(1), 2, 0x120).unwrap();
    t.add(19, 0, row(1), 3, 0x121).unwrap();
    t.set_list(18, 1, text.as_ptr(), text.len() as u32, 2)
        .unwrap();
    assert_eq!(unsafe { t.list(18, 1) }.entry(1), Some(&b"B"[..]));
    t.remove(18);
    assert!(t.rows(18).is_empty());
    assert!(unsafe { t.list(18, 1) }.is_empty());
    assert_eq!(t.of_param(2), None);
    assert_eq!(t.of_param(3), Some((19, 0)), "another type keeps its rows");
    assert_eq!(
        t.set_list(18, LISTS, text.as_ptr(), 1, 1),
        Err(()),
        "no fifth list"
    );
}

#[test]
fn midi_numbers_name_the_code_of_a_row_or_a_shown_word_and_shown_words_have_a_format() {
    use crate::ext::ctl::Ctl;
    let mut t = ExtTable::new();
    t.set_first(16);
    let cc = |c: u32| Ctl::new(0x80 | c);
    t.add(
        18,
        0,
        row(1).with_ctl(Ctl::new(0x80 | 40 | (0x8000 | 1 << 7 | 73) << 8)),
        2,
        0x120,
    )
    .unwrap();
    t.add(18, 1, row(1), 3, 0x121).unwrap();
    let harm = Format::new(class::DEC2, 0, 0x3f00);
    t.show_param(18, 9, 0x127, harm, NO_LIST, 0x5900, cc(44))
        .unwrap();
    assert_eq!(t.midi_code(18, MIDI_CC, 40), 0x120);
    assert_eq!(t.midi_code(18, MIDI_NRPN, 1 << 7 | 73), 0x120);
    assert_eq!(
        t.midi_code(18, MIDI_CC, 44),
        0x127,
        "a shown parameter word"
    );
    assert_eq!(t.midi_code(18, MIDI_CC, 41), 0, "no row has it");
    assert_eq!(t.midi_code(19, MIDI_CC, 40), 0, "another type");
    unsafe {
        let (f, _, max) = t.format_of(9).unwrap();
        assert_eq!((f, max), (harm, 0x5900));
        assert_eq!(
            t.format_of(2).unwrap().0,
            row(1).format(),
            "an extended row's own"
        );
        assert!(t.format_of(10).is_none());
    }
    for k in 0..SHOWS - 1 {
        t.show_param(18, 20 + k, 0x130, harm, NO_LIST, 0, cc(1))
            .unwrap();
    }
    assert_eq!(
        t.show_param(18, 40, 0x140, harm, NO_LIST, 0, cc(1)),
        Err(()),
        "a ninth word"
    );
    t.remove(18);
    assert_eq!(t.midi_code(18, MIDI_CC, 44), 0);
    assert!(unsafe { t.format_of(9) }.is_none());
}
