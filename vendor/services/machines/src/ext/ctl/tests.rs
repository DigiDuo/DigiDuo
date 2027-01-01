use super::*;

#[test]
fn the_cc_and_nrpn_words_of_the_header_macros_decode_and_give_the_firmware_table_words() {
    // DK_EXT_C_CC(32) | DK_EXT_C_NRPN(1, 105) | DK_EXT_C_MOD | DK_EXT_C_FINE
    let c = Ctl::new((0x80 | 32) | (0x8000 | 1 << 7 | 105) << 8 | MOD | FINE);
    assert!(c.valid());
    assert_eq!((c.cc(), c.nrpn()), (Some(32), Some(233)));
    assert!(c.is_mod() && c.fine() && !c.nolock());
    // as the stock rows: TUNE has CC 16 (`0x0010ffff`), track level NRPN 1:100 (`0xe4`)
    assert_eq!(c.table_words(), (32 << 16 | 0xffff, 233));
    assert_eq!(Ctl::new(0).table_words(), (0xffff_ffff, 0xffff_ffff));
    assert_eq!((Ctl::new(0).cc(), Ctl::new(0).nrpn()), (None, None));
    assert_eq!(Ctl::new(0x80).cc(), Some(0), "CC 0 is a CC");
}

#[test]
fn a_cc_or_nrpn_without_its_mark_and_unknown_flags_are_refused() {
    assert!(Ctl::new(0).valid());
    assert!(!Ctl::new(5).valid(), "a CC number without 0x80");
    assert!(!Ctl::new(5 << 8).valid(), "an NRPN without 0x8000");
    assert!(!Ctl::new(1 << 27).valid(), "an unknown flag");
    assert!(Ctl::new(NOLOCK).valid());
}
