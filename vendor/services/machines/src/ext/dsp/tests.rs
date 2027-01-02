use super::*;
use crate::ext::record::tests::dsp_body;

#[test]
fn the_tempo_word_is_the_float_division_for_every_tempo() {
    for t in 1..=0xffffu32 {
        assert_eq!(tempo_bits(t), (t as f32 / 120.0).to_bits(), "tempo {t}");
    }
    assert_eq!(tempo_bits(0), 0);
    assert_eq!(f32::from_bits(tempo_bits(14400)), 120.0);
}

#[test]
fn a_track_block_takes_each_source_and_the_tempo_last() {
    let mut out = Out {
        magic: MAGIC,
        count: [0; TRACKS],
        val: [[0xdead; HALFWORDS]; TRACKS],
    };
    let map = dsp_body(
        7,
        DSP_TEMPO,
        &[SRC_CENTRE, 1 + 3, 0, SRC_STOCK | 26, 1 + 50],
    );
    unsafe {
        out.fill(
            2,
            9,
            map.as_ptr(),
            |e| 0x100 * e as i32 - 0x8000, // a negative value stays its 16 bits
            |j| j as i32,
            17280,
        )
    };
    let (v, n) = out.track(2);
    assert_eq!(n, 46);
    assert_eq!(v[HALFWORDS - 1], 1, "publish even after a quiet block");
    assert_eq!(&v[..5], &[0x4000, 0x8300, 0, 26, 0xb200]);
    assert_eq!(v[5], 0xdead, "a halfword without a source is not written");
    assert_eq!((v[42], v[43]), (9, 0), "word 21 names the type");
    let bpm = f32::from_bits(v[44] as u32 | (v[45] as u32) << 16);
    assert_eq!(bpm, 144.0);
    out.clear(2);
    assert_eq!(out.track(2).1, 0);
}

#[test]
fn a_map_without_the_tempo_flag_sends_its_count_only() {
    let mut out = Out {
        magic: MAGIC,
        count: [0; TRACKS],
        val: [[0; HALFWORDS]; TRACKS],
    };
    let map = dsp_body(7, 0, &[1; 30]);
    unsafe { out.fill(15, 9, map.as_ptr(), |_| 5, |_| 0, 14400) };
    assert_eq!(out.track(15).1, 44, "the halfwords and the type word");
    assert_eq!(out.track(15).0[44], 0);
}

#[test]
fn moving_stock_parameters_match_full_fill_without_touching_other_tracks() {
    let map = dsp_body(
        7,
        DSP_TEMPO,
        &[SRC_CENTRE, 1, SRC_STOCK | 26, 0, SRC_STOCK | 34],
    );
    let mut out = Out::new_for_test();
    let mut reference = Out::new_for_test();
    unsafe {
        for track in 0..2 {
            out.fill(track, 17, map.as_ptr(), |_| 257, |_| 0, 14400);
        }
        let frozen = out.val[1];
        for j in 0..71 {
            out.val[0][HALFWORDS - 1] = 0;
            let stock = |index| if index == j { 12345 } else { 0 };
            out.refresh_stock(0, map.as_ptr(), stock);
            reference.fill(0, 17, map.as_ptr(), |_| 257, stock, 14400);
            assert_eq!(&out.val[0][..46], &reference.val[0][..46]);
            assert_eq!(out.val[1], frozen);
            assert_eq!(
                out.val[0][HALFWORDS - 1] != 0,
                matches!(j, 26 | 27 | 34 | 35)
            );
        }
    }
}
