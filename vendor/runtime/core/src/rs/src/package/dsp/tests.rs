use super::relocate_field;

#[test]
fn the_three_relocation_kinds_add_the_shift_to_their_field() {
    // 48-bit instructions in boot-stream order (parcels little endian), then a data word: the fields patchkit's reference loader writes
    let mut abs24 = [0x04, 0x18, 0x1c, 0x00, 0xa7, 0x35];
    let mut abs32 = [0x1c, 0x0f, 0x25, 0x00, 0x88, 0xdd];
    let mut data32 = 0x001c_50d9u32.to_le_bytes();
    unsafe {
        assert!(relocate_field(abs24.as_mut_ptr(), 0, 0x9_0000));
        assert!(relocate_field(abs32.as_mut_ptr(), 1, 0x2000_0000));
        assert!(relocate_field(data32.as_mut_ptr(), 2, 0x9_0000));
        // a 24-bit target that does not fit is refused
        assert!(!relocate_field(abs24.as_mut_ptr(), 0, 0xff_0000));
    }
    assert_eq!(abs24, [0x04, 0x18, 0x25, 0x00, 0xa7, 0x35]);
    assert_eq!(abs32, [0x1c, 0x0f, 0x25, 0x20, 0x88, 0xdd]);
    assert_eq!(u32::from_le_bytes(data32), 0x0025_50d9);
}
