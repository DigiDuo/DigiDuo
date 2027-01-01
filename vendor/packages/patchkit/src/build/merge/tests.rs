use super::*;
use crate::dko::{DkoReloc, DkoSection, DkoSymbol, FORMAT};

fn sym(name: &str, section: Option<&str>, global: bool) -> DkoSymbol {
    DkoSymbol {
        name: name.into(),
        section: section.map(Into::into),
        value: 0,
        global,
    }
}

fn obj(section: &str, symbols: Vec<DkoSymbol>) -> Dko {
    Dko {
        format: FORMAT,
        arch: "sharc".into(),
        source_sha256: section.into(),
        toolchain: Default::default(),
        sections: vec![DkoSection {
            name: section.into(),
            kind: "text".into(),
            align: 8,
            size: 6,
            hex: "000000000000".into(),
        }],
        symbols,
        relocs: vec![DkoReloc {
            section: section.into(),
            offset: 0,
            rtype: "sharc.abs24".into(),
            symbol: section.into(),
            addend: 0,
        }],
    }
}

#[test]
fn a_merge_defines_the_imports_of_the_other_object_and_keeps_everything_else() {
    let mut a = obj(
        "seg_pmco",
        vec![
            sym("seg_pmco", Some("seg_pmco"), false),
            sym("_adapter", Some("seg_pmco"), true),
            sym("_fmt_engine", None, true),
            sym("_dk_page_word", None, true),
        ],
    );
    let b = obj(
        "lift.text",
        vec![
            sym("lift.text", Some("lift.text"), false),
            sym("_fmt_engine", Some("lift.text"), true),
            sym("_dk_page_word", None, true),
        ],
    );
    join(&mut a, b).unwrap();
    let names: Vec<(&str, bool)> = a
        .symbols
        .iter()
        .map(|s| (s.name.as_str(), s.section.is_some()))
        .collect();
    assert_eq!(
        names,
        [
            ("seg_pmco", true),
            ("_adapter", true),
            ("_dk_page_word", false),
            ("lift.text", true),
            ("_fmt_engine", true),
        ]
    );
    assert_eq!(a.sections.len(), 2);
    assert_eq!(a.relocs.len(), 2);
}

#[test]
fn a_merge_refuses_a_name_in_both_objects() {
    let mut a = obj("seg_pmco", vec![sym("_x", Some("seg_pmco"), true)]);
    let e = join(&mut a.clone(), obj("seg_pmco", vec![])).unwrap_err();
    assert!(e.0.contains("section seg_pmco"), "{}", e.0);
    let e = join(
        &mut a,
        obj("lift.text", vec![sym("_x", Some("lift.text"), false)]),
    )
    .unwrap_err();
    assert!(e.0.contains("symbol _x"), "{}", e.0);
}

#[test]
fn an_absent_merged_object_names_the_command_that_makes_it() {
    let root = std::env::temp_dir();
    let why = absent(&root, &["out/dsplift/no-such-lift.dko.json".into()]).unwrap();
    assert!(why.contains("tools.dsplift.lift no-such-lift"), "{why}");
    assert!(source_hash(&root, "x", &["out/dsplift/no-such-lift.dko.json".into()]).is_err());
    assert_eq!(source_hash(&root, "x", &[]).unwrap(), "x");
}
