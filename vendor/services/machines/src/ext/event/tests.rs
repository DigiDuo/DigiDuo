use super::*;
use std::vec::Vec;

fn event(entries: &[(i16, i16)]) -> Vec<u8> {
    let mut e = std::vec![0u8; ENTRIES + CAPACITY * ENTRY];
    e[COUNT..COUNT + 4].copy_from_slice(&(entries.len() as u32).to_be_bytes());
    for (i, &(x, v)) in entries.iter().enumerate() {
        let at = ENTRIES + i * ENTRY;
        e[at..at + 2].copy_from_slice(&x.to_be_bytes());
        e[at + 2..at + 4].copy_from_slice(&v.to_be_bytes());
    }
    e
}

fn entries(e: &Event) -> Vec<(i32, i32)> {
    unsafe { (0..e.count()).map(|i| e.get(i)).collect() }
}

#[test]
fn append_adds_behind_the_stock_entries() {
    let mut b = event(&[(3, 0x100), (0x2a, 0x200)]);
    let e = unsafe { Event::at(b.as_mut_ptr()) }.unwrap();
    assert!(unsafe { e.append(0x48, 0x300) });
    assert_eq!(
        entries(&e),
        std::vec![(3, 0x100), (0x2a, 0x200), (0x48, 0x300)]
    );
}

#[test]
fn a_full_event_takes_no_more() {
    let full: Vec<(i16, i16)> = (0..CAPACITY).map(|i| (i as i16 % 0x47, 0)).collect();
    let mut b = event(&full);
    let e = unsafe { Event::at(b.as_mut_ptr()) }.unwrap();
    assert!(!unsafe { e.append(0x48, 1) });
    assert_eq!(unsafe { e.count() }, CAPACITY);
}

#[test]
fn split_gives_the_stock_entries_first_and_the_extended_ones_to_f() {
    let mut b = event(&[(0x48, 1), (3, 2), (0x50, 3), (0x46, 4), (0x7a, 5)]);
    let e = unsafe { Event::at(b.as_mut_ptr()) }.unwrap();
    let mut ext = Vec::new();
    let n = unsafe { e.split(|x, v| ext.push((x, v))) };
    assert_eq!(n, 2);
    assert_eq!(
        ext,
        std::vec![(0x48, 1), (0x50, 3)],
        "0x7a is past the extended rows"
    );
    assert_eq!(
        entries(&e),
        std::vec![(3, 2), (0x46, 4), (0x48, 1), (0x50, 3), (0x7a, 5)],
        "nothing lost, the count unchanged"
    );
    // a second split (the stock applier runs twice on one event in vector 191) gives the same
    let mut again = Vec::new();
    assert_eq!(unsafe { e.split(|x, v| again.push((x, v))) }, 2);
    assert_eq!(again, ext);
}
