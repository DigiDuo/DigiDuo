use super::*;

#[test]
fn every_row_has_its_own_id_between_0x4d_and_0x7f() {
    let mut seen = [false; 0x80];
    for &id in ID.iter() {
        assert!((ID_FIRST..=ID_LAST).contains(&id), "{id:#x}");
        assert!(!seen[id as usize], "{id:#x} twice");
        seen[id as usize] = true;
    }
    assert_eq!(
        ID.len(),
        (ID_LAST - ID_FIRST + 1) as usize,
        "all 51 ids are used"
    );
}

#[test]
fn index_and_id_map_back_and_forth() {
    for e in 0..MAX as u32 {
        let x = FIRST + e;
        let id = of_index(x).unwrap();
        assert_eq!(index_of(id), Some(x));
    }
    assert_eq!(of_index(0x46), None, "a stock index has no extended id");
    assert_eq!(of_index(FIRST + MAX as u32), None);
    assert_eq!(index_of(0x4c), None, "a stock id is not an extended row's");
}

#[test]
fn the_first_rows_take_174s_ids() {
    // 174 §4: e 0..23 the stock-safe destination ids, e 24..31 the next eight
    assert_eq!(&ID[..4], &[77, 78, 80, 81]);
    assert_eq!(ID[23], 116);
    assert_eq!(&ID[24..32], &[79, 82, 84, 85, 88, 91, 93, 94]);
}

#[test]
fn every_storage_byte_matches_the_original_lookup() {
    for id in 0..=u8::MAX {
        let expected = ID.iter().position(|&i| i == id).map(|e| FIRST + e as u32);
        assert_eq!(index_of(id), expected);
    }
}
