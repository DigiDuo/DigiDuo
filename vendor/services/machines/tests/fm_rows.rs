//! Every row of the two Digitone II FM machines (FM TONE 38 rows, FM DRUM 30) through the machines service's extended-row code on the host (finding
//! 186 §2): the module's row table (`src/rows.c`, built and dumped by the module's `tests/rows-host.c` with the host C compiler) becomes the records its `init`
//! writes, and per row: the record reads back; the display at the minimum, the default, the maximum and 5/8 of the range is the Digitone II's text (its
//! formatters as finding 186 §1 reads them from the DN2 1.12 image and its screen); the CC and NRPN lookups answer the row; the sound's value survives a save
//! and load of the slice table, a sound copy, and a machine change away and back gives the defaults (as the DN2's machine select); a p-lock is set, read,
//! saved, loaded, copied to another track and cleared; a held value (a CC in, a trig's lock) is the value in effect; an LFO moves exactly the rows with the
//! `MOD` flag and clamps to `0..0x7f00`, as the DN2's stock pass; the DSP block's halfword `slot - 25` carries the row. The six parameter words: display, MIDI and DSP block
//! (their locks, LFOs and storage are the stock firmware's: device tests).
use dkrt_sdk::records::{KIND_DSP_MAP, KIND_EXT_ROWS, KIND_EXT_TEXT};
use dkrt_svc_machines::ext::dsp::Out;
use dkrt_svc_machines::ext::format::{Format, List};
use dkrt_svc_machines::ext::lanes::{Lanes, COUNTS, LANE, LANES, STEPS, TRACKS};
use dkrt_svc_machines::ext::live::Live;
use dkrt_svc_machines::ext::modulation::Modulation;
use dkrt_svc_machines::ext::record::{
    self, NAME, ROWS_PER, ROW_BYTES, SHORT, SRC_CENTRE, SRC_STOCK,
};
use dkrt_svc_machines::ext::slab::{Slab, ENTRIES, ENTRY, FIRST, OFFSET};
use dkrt_svc_machines::ext::table::{ExtTable, Row, MIDI_CC, MIDI_NRPN, NO_LIST};
use dkrt_svc_machines::ext::{id, Ctl};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Mutex;

// ---- the module's row table, from its host dump -------------------------------------------------------------------------------------------------------

const AT_PARAM: i64 = 1;
const AT_EXT: i64 = 2;
const AT_TUNE: i64 = 3;
const NO_KNOB: i64 = 0xff;

#[derive(Debug, Clone)]
enum J {
    N(i64),
    S(String),
    A(Vec<J>),
    O(BTreeMap<String, J>),
}

impl J {
    fn get(&self, k: &str) -> &J {
        match self {
            J::O(m) => m.get(k).unwrap_or_else(|| panic!("no field {k}")),
            _ => panic!("not an object"),
        }
    }
    fn n(&self, k: &str) -> i64 {
        match self.get(k) {
            J::N(n) => *n,
            _ => panic!("{k} is not a number"),
        }
    }
    fn s(&self, k: &str) -> String {
        match self.get(k) {
            J::S(s) => s.clone(),
            _ => panic!("{k} is not a text"),
        }
    }
    fn arr(&self) -> &[J] {
        match self {
            J::A(a) => a,
            _ => panic!("not an array"),
        }
    }
}

/// The dump's JSON: objects, arrays, plain strings and integers (what `rows-host.c` prints).
fn parse(s: &[u8], i: &mut usize) -> J {
    let ws = |i: &mut usize| {
        while s[*i].is_ascii_whitespace() {
            *i += 1
        }
    };
    ws(i);
    match s[*i] {
        b'{' => {
            *i += 1;
            let mut m = BTreeMap::new();
            loop {
                ws(i);
                if s[*i] == b'}' {
                    *i += 1;
                    return J::O(m);
                }
                let J::S(k) = parse(s, i) else { panic!("key") };
                ws(i);
                assert_eq!(s[*i], b':');
                *i += 1;
                m.insert(k, parse(s, i));
                ws(i);
                if s[*i] == b',' {
                    *i += 1;
                }
            }
        }
        b'[' => {
            *i += 1;
            let mut a = Vec::new();
            loop {
                ws(i);
                if s[*i] == b']' {
                    *i += 1;
                    return J::A(a);
                }
                a.push(parse(s, i));
                ws(i);
                if s[*i] == b',' {
                    *i += 1;
                }
            }
        }
        b'"' => {
            let start = *i + 1;
            *i = start;
            while s[*i] != b'"' {
                *i += 1;
            }
            *i += 1;
            J::S(String::from_utf8(s[start..*i - 1].to_vec()).unwrap())
        }
        _ => {
            let start = *i;
            while s[*i] == b'-' || s[*i].is_ascii_digit() {
                *i += 1;
            }
            J::N(std::str::from_utf8(&s[start..*i]).unwrap().parse().unwrap())
        }
    }
}

fn root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../..")
}

/// `modules/machine/tkt/<module>`'s row table, from `tests/rows-host.c` and `src/rows.c` built for the host (once per module; the tests run in parallel).
fn dump(module: &str) -> J {
    static DUMPS: Mutex<BTreeMap<String, J>> = Mutex::new(BTreeMap::new());
    let mut cache = DUMPS.lock().unwrap_or_else(|e| e.into_inner());
    cache
        .entry(module.to_string())
        .or_insert_with(|| build(module))
        .clone()
}

fn build(module: &str) -> J {
    let dir = root().join("modules/machine/tkt").join(module);
    let tmp = std::env::temp_dir().join(format!("fm-rows-{module}-{}", std::process::id()));
    let out = Command::new(std::env::var("CC").unwrap_or_else(|_| "cc".into()))
        .args(["-std=c11", "-Wall", "-Werror", "-I"])
        .arg(root().join("sdk/include"))
        .arg("-I")
        .arg(dir.join("src"))
        .arg(dir.join("tests/rows-host.c"))
        .arg(dir.join("src/rows.c"))
        .arg("-o")
        .arg(&tmp)
        .output()
        .expect("the host C compiler runs");
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    let text = Command::new(&tmp).output().expect("the dump runs").stdout;
    let _ = std::fs::remove_file(&tmp);
    let mut i = 0;
    parse(&text, &mut i)
}

/// A row of the dump.
#[derive(Debug, Clone)]
struct FmRow {
    short: String,
    name: String,
    min: i32,
    max: i32,
    def: i32,
    display: u32,
    flags: u32,
    list: u32,
    arg: i32,
    at: i64,
    index: usize,
    page: i64,
    knob: i64,
    slot: usize,
    fine: bool,
    lfo: bool,
    cc: i64,
    nrpn: i64,
}

fn rows(d: &J) -> Vec<FmRow> {
    d.get("rows")
        .arr()
        .iter()
        .map(|r| FmRow {
            short: r.s("short"),
            name: r.s("name"),
            min: r.n("min") as i32,
            max: r.n("max") as i32,
            def: r.n("def") as i32,
            display: r.n("display") as u32,
            flags: r.n("flags") as u32,
            list: r.n("list") as u32,
            arg: r.n("arg") as i32,
            at: r.n("at"),
            index: r.n("index") as usize,
            page: r.n("page"),
            knob: r.n("knob"),
            slot: r.n("slot") as usize,
            fine: r.n("fine") != 0,
            lfo: r.n("lfo") != 0,
            cc: r.n("cc"),
            nrpn: r.n("nrpn"),
        })
        .collect()
}

/// The text lists (NUL-separated, `|` in the dump) and their counts; FM DRUM has none.
fn lists(d: &J) -> Vec<(Vec<u8>, u32)> {
    let J::O(m) = d else { unreachable!() };
    let Some(l) = m.get("lists") else {
        return Vec::new();
    };
    l.arr()
        .iter()
        .map(|x| {
            let mut t: Vec<u8> = x
                .s("text")
                .bytes()
                .map(|c| if c == b'|' { 0 } else { c })
                .collect();
            t.push(0);
            (t, x.n("count") as u32)
        })
        .collect()
}

// ---- the records `init` writes (src/module.c) ----------------------------------------------------------------------------------------------------------

/// The control word of `module.c`'s `ctl_of`.
fn ctl_of(r: &FmRow) -> Ctl {
    let mut c = 0u32;
    if r.lfo {
        c |= 1 << 24;
    }
    if r.fine {
        c |= 1 << 25;
    }
    if r.cc >= 0 {
        c |= 0x80 | r.cc as u32;
    }
    if r.nrpn >= 0 {
        c |= (0x8000 | r.nrpn as u32) << 8;
    }
    if r.knob == NO_KNOB {
        c |= 1 << 26;
    }
    Ctl::new(c)
}

fn display_word(r: &FmRow) -> u32 {
    r.display | r.flags << 8 | r.list << 16
}

fn put(b: &mut [u8], at: usize, v: u32) {
    b[at..at + 4].copy_from_slice(&v.to_be_bytes());
}

/// The `EXT_ROWS` records of `module.c`'s `add_ext_rows`: eight rows each, by row number e.
fn ext_records(key: u32, rs: &[FmRow], count: usize) -> Vec<Vec<u8>> {
    (0..count)
        .step_by(ROWS_PER)
        .map(|first| {
            let n = (count - first).min(ROWS_PER);
            let mut b = vec![0u8; record::body_len(KIND_EXT_ROWS).unwrap()];
            put(&mut b, 0, key);
            put(&mut b, 4, first as u32);
            put(&mut b, 8, n as u32);
            for r in rs
                .iter()
                .filter(|r| r.at == AT_EXT && (first..first + n).contains(&r.index))
            {
                let o = 12 + ROW_BYTES * (r.index - first);
                put(&mut b, o, r.min as u32);
                put(&mut b, o + 4, r.max as u32);
                put(&mut b, o + 8, r.def as u32);
                put(&mut b, o + 12, display_word(r));
                put(&mut b, o + 16, r.arg as u32);
                put(&mut b, o + 20, ctl_of(r).word());
                let (nm, sh) = (r.name.as_bytes(), r.short.as_bytes());
                b[o + 24..o + 24 + nm.len().min(NAME - 1)]
                    .copy_from_slice(&nm[..nm.len().min(NAME - 1)]);
                b[o + 24 + NAME..o + 24 + NAME + sh.len().min(SHORT - 1)]
                    .copy_from_slice(&sh[..sh.len().min(SHORT - 1)]);
            }
            b
        })
        .collect()
}

/// The `DSP_MAP` record of `module.c`'s `add_dsp_map` (count 41 for FM TONE, 30 for FM DRUM; the tempo flag on FM TONE).
fn dsp_record(key: u32, rs: &[FmRow], count: u32, tempo: bool) -> Vec<u8> {
    const MIRROR: [u8; 6] = [26, 27, 31, 32, 33, 34];
    let mut b = vec![0u8; record::body_len(KIND_DSP_MAP).unwrap()];
    put(&mut b, 0, key);
    put(&mut b, 4, count);
    put(&mut b, 8, tempo as u32);
    for r in rs {
        b[12 + r.slot - 25] = match r.at {
            AT_EXT => 1 + r.index as u8,
            AT_PARAM => SRC_STOCK | MIRROR[r.index],
            _ => SRC_CENTRE,
        };
    }
    b
}

// ---- the Digitone II's display (finding 186 §1) ---------------------------------------------------------------------------------------------------------

/// `0x400e305a`: `"%s%d.%02d"`, "0.00" for zero, at least one hundredth for 1..7 raw, no plus sign.
fn dn2_dec(v: i32, scale: i32) -> String {
    if v == 0 {
        return if scale == 100 {
            "0.00".into()
        } else {
            "0.0".into()
        };
    }
    let a = v.abs();
    let mut f = ((a & 0xff) * scale) >> 8;
    if a <= 7 {
        f = f.max(1);
    }
    let sign = if v < 0 { "-" } else { "" };
    if scale == 100 {
        format!("{sign}{}.{f:02}", a >> 8)
    } else {
        format!("{sign}{}.{f}", a >> 8)
    }
}

/// The DN2 formatter of each row (T1 `+0x34` of codes 0xc8..0xed and 0x107..0x124, by short name in `rows.c` order), applied to raw `v`.
fn dn2_text(fmt: u32, v: i32, list: &[&[u8]]) -> String {
    let entry = |i: i32| {
        String::from_utf8(list[i.clamp(0, list.len() as i32 - 1) as usize].to_vec()).unwrap()
    };
    match fmt {
        0x400e3030 => format!("{}", v >> 8),
        0x400e3262 | 0x400e304e => format!("{}", (v + 0x100) >> 8),
        0x400e3254 => format!("{}", (v - 0x4000) >> 8),
        0x400e305a => dn2_dec(v, 100),
        0x400e3246 => dn2_dec(v - 0x3f00, 100),
        0x400e3224 => dn2_dec(v - 0x4000, 100),
        0x400e30e8 => dn2_dec(v, 10),
        0x400e3858 if v >> 8 == 127 => "INF".into(),
        0x400e3858 => dn2_dec(v, 100),
        0x400e3568 => (if v >> 8 != 0 { "ON" } else { "OFF" }).into(),
        0x400e3954 | 0x400e38c4 | 0x400e3896 => entry(v >> 8),
        0x400e38f2 => {
            let i = v >> 1;
            format!("{}/{}", entry(i % 19), entry(i / 19))
        }
        0x400e39c0 => {
            let d = ((v * 2000) >> 15) - 1000;
            match d {
                d if d <= -1000 => "-1.000".into(),
                0 => "0.000".into(),
                d => format!("{}0.{:03}", if d < 0 { "-" } else { "+" }, d.abs()),
            }
        }
        0x400e3198 => {
            let n = ((v * 0x7cff) >> 15) + 1;
            if n % 1000 == 0 {
                format!("{}.0", n / 1000)
            } else if n / 1000 <= 9 {
                format!("{}.{:03}", n / 1000, n % 1000)
            } else {
                format!("{}.{:02}", n / 1000, n % 1000 / 10)
            }
        }
        _ => panic!("formatter {fmt:#x}"),
    }
}

/// The DN2 formatter (T1 `+0x34`) of each row by its short name, in `rows.c` order (DN2 1.12 image, finding 186 §1).
const TONE_DN2: [(&str, u32); 38] = [
    ("ALGO", 0x400e3262),
    ("RTOC", 0x400e38c4),
    ("RTOA", 0x400e3896),
    ("RTOB", 0x400e38f2),
    ("HARM", 0x400e3246),
    ("DTUN", 0x400e305a),
    ("FDBK", 0x400e3030),
    ("MIX", 0x400e3254),
    ("ATK", 0x400e3030),
    ("DEC", 0x400e3030),
    ("END", 0x400e3030),
    ("LEV", 0x400e3030),
    ("ATK", 0x400e3030),
    ("DEC", 0x400e3030),
    ("END", 0x400e3030),
    ("LEV", 0x400e3030),
    ("ADEL", 0x400e3030),
    ("ATRG", 0x400e3568),
    ("ARST", 0x400e3568),
    ("PHRT", 0x400e3954),
    ("BDEL", 0x400e3030),
    ("BTRG", 0x400e3568),
    ("BRST", 0x400e3568),
    ("COFF", 0x400e39c0),
    ("AOFF", 0x400e39c0),
    ("B1OF", 0x400e39c0),
    ("B2OF", 0x400e39c0),
    ("KSA", 0x400e3030),
    ("KSB1", 0x400e3030),
    ("KSB2", 0x400e3030),
    ("PITCH", 0x400e3254),
    ("P2A4", 0x400e3254),
    ("RALL", 0x400e3254),
    ("LVAB", 0x400e3254),
    ("ATAB", 0x400e3254),
    ("DCAB", 0x400e3254),
    ("EDAB", 0x400e3254),
    ("DEAB", 0x400e3254),
];
const DRUM_DN2: [(&str, u32); 30] = [
    ("TUNE", 0x400e3224),
    ("STIM", 0x400e305a),
    ("SDEP", 0x400e3030),
    ("ALGO", 0x400e304e),
    ("OP.C", 0x400e305a),
    ("OP.AB", 0x400e305a),
    ("FDBK", 0x400e3030),
    ("FOLD", 0x400e305a),
    ("RATIO", 0x400e3198),
    ("DEC", 0x400e30e8),
    ("END", 0x400e30e8),
    ("MOD", 0x400e3030),
    ("RATIO", 0x400e3198),
    ("DEC", 0x400e30e8),
    ("END", 0x400e30e8),
    ("MOD", 0x400e3030),
    ("HOLD", 0x400e305a),
    ("DEC", 0x400e3858),
    ("PH.C", 0x400e3030),
    ("LEV", 0x400e3030),
    ("N.RST", 0x400e3568),
    ("N.RM", 0x400e3568),
    ("N.HLD", 0x400e305a),
    ("N.DEC", 0x400e3858),
    ("TRAN", 0x400e305a),
    ("T.LEV", 0x400e3030),
    ("BASE", 0x400e3030),
    ("WDTH", 0x400e3030),
    ("GRAN", 0x400e3030),
    ("N.LEV", 0x400e3030),
];

/// The values each row is shown and stored at: minimum, default, maximum, 5/8 of the range on a multiple of 0x40 (the DN2 capture's states), and 1..7 raw
/// above the minimum (the smallest steps the fine turn and the LFO reach).
fn values(r: &FmRow) -> Vec<i32> {
    let mut v = vec![
        r.min,
        r.def,
        r.max,
        (r.min + (r.max - r.min) * 5 / 8) & !0x3f,
    ];
    v.extend((1..=7).map(|k| r.min + k).filter(|&x| x <= r.max));
    v
}

// ---- the checks -----------------------------------------------------------------------------------------------------------------------------------------

struct Machine {
    module: &'static str,
    dn2: &'static [(&'static str, u32)],
    rows: usize,
    ext: usize,
    dsp_count: u32,
    tempo: bool,
}

const MACHINES: [Machine; 2] = [
    Machine {
        module: "fm-tone",
        dn2: &TONE_DN2,
        rows: 38,
        ext: 32,
        dsp_count: 41,
        tempo: true,
    },
    Machine {
        module: "fm-drum",
        dn2: &DRUM_DN2,
        rows: 30,
        ext: 23,
        dsp_count: 30,
        tempo: false,
    },
];

const TY: u32 = 20;
const KEY: u32 = 0x1234_5678;
/// The parameter code that shows extended row e (a host stand-in for the reserved rows `apply` takes).
const fn code_of(e: usize) -> u32 {
    0x900 + e as u32
}

/// One machine's state on the host: the table with its rows and lists (as `apply` fills it), the record bytes it points into.
struct Loaded {
    rs: Vec<FmRow>,
    table: Box<ExtTable>,
    texts: Vec<Vec<u8>>,
    dsp: Vec<u8>,
}

fn load(m: &Machine) -> Loaded {
    let d = dump(m.module);
    let rs = rows(&d);
    assert_eq!(rs.len(), m.rows, "{}: rows", m.module);
    for (r, (short, _)) in rs.iter().zip(m.dn2) {
        assert_eq!(
            &r.short, short,
            "{}: rows.c order against the DN2 table",
            m.module
        );
    }
    let mut table = Box::new(ExtTable::new());
    table.set_first(TY);
    // EXT_ROWS: each record is one `body_ok` reads, and its rows read back as `rows.c` declares them
    for b in ext_records(KEY, &rs, m.ext) {
        unsafe {
            assert!(
                record::body_ok(KIND_EXT_ROWS, b.as_ptr()),
                "{}: an EXT_ROWS record",
                m.module
            );
            let (first, n) = record::rows_span(b.as_ptr());
            for i in 0..n {
                let e = first + i;
                let got = record::row(b.as_ptr(), i);
                let r = rs.iter().find(|r| r.at == AT_EXT && r.index == e).unwrap();
                let want = Row::new(
                    r.min,
                    r.max,
                    r.def,
                    Format::new(r.display as u8, r.flags as u8, r.arg),
                    r.list as u8,
                )
                .with_ctl(ctl_of(r));
                assert_eq!(
                    got, want,
                    "{} row {} ({}): the record reads back",
                    m.module, e, r.short
                );
                table.add(TY, e, got, e, code_of(e)).unwrap();
            }
        }
    }
    let mut texts = Vec::new();
    for (t, count) in lists(&d) {
        let mut b = vec![0u8; record::body_len(KIND_EXT_TEXT).unwrap()];
        put(&mut b, 0, KEY);
        put(&mut b, 4, texts.len() as u32);
        put(&mut b, 8, count);
        b[12..12 + t.len()].copy_from_slice(&t);
        unsafe {
            assert!(
                record::body_ok(KIND_EXT_TEXT, b.as_ptr()),
                "{}: a text record",
                m.module
            )
        };
        texts.push(b);
    }
    for (n, b) in texts.iter().enumerate() {
        let (_, count, at) = unsafe { record::text(b.as_ptr()) };
        table
            .set_list(TY, n, at, (b.len() - 12) as u32, count)
            .unwrap();
    }
    for r in rs.iter().filter(|r| r.at == AT_PARAM) {
        let f = Format::new(r.display as u8, r.flags as u8, r.arg);
        table
            .show_param(
                TY,
                70 + r.index,
                0x800 + r.index as u32,
                f,
                r.list as u8,
                r.max,
                ctl_of(r),
            )
            .unwrap();
    }
    let dsp = dsp_record(KEY, &rs, m.dsp_count, m.tempo);
    unsafe {
        assert!(
            record::body_ok(KIND_DSP_MAP, dsp.as_ptr()),
            "{}: the DSP_MAP record",
            m.module
        )
    };
    Loaded {
        rs,
        table,
        texts,
        dsp,
    }
}

fn list_of<'a>(l: &'a Loaded, r: &FmRow) -> List<'a> {
    if r.list as u8 == NO_LIST {
        return List::empty();
    }
    let b = &l.texts[r.list as usize];
    let (_, count, _) = unsafe { record::text(b.as_ptr()) };
    List::new(&b[12..], count as usize)
}

fn render(f: Format, v: i32, max: i32, list: List<'_>) -> String {
    let mut buf = [0u8; 24];
    let n = f.render(v, max, list, &mut buf);
    String::from_utf8(buf[..n].to_vec()).unwrap()
}

#[test]
fn every_row_shows_the_digitone_ii_text_at_its_minimum_default_maximum_and_between() {
    for m in &MACHINES {
        let l = load(m);
        for (r, &(_, fmt)) in l.rs.iter().zip(m.dn2) {
            if r.at == AT_TUNE {
                continue; // the Digitakt II's own TUNE: its display is the stock row's (deviation in finding 186)
            }
            let list = list_of(&l, r);
            let entries: Vec<&[u8]> = (0..list.len()).map(|i| list.entry(i).unwrap()).collect();
            for v in values(r) {
                let got = render(
                    Format::new(r.display as u8, r.flags as u8, r.arg),
                    v,
                    r.max,
                    list,
                );
                assert_eq!(
                    got,
                    dn2_text(fmt, v, &entries),
                    "{} {} at {v:#x}",
                    m.module,
                    r.short
                );
            }
        }
    }
}

#[test]
fn the_texts_the_digitone_ii_screen_showed() {
    // finding 186 §1: the DN2 1.12 screen at minimum, default, maximum and 5/8 (one row of each formatter)
    let l = load(&MACHINES[0]);
    let show = |short: &str, v: i32| {
        let r = l.rs.iter().find(|r| r.short == short).unwrap();
        render(
            Format::new(r.display as u8, r.flags as u8, r.arg),
            v,
            r.max,
            list_of(&l, r),
        )
    };
    assert_eq!(
        [
            show("HARM", 0x2500),
            show("HARM", 0x3f00),
            show("HARM", 0x4580),
            show("HARM", 0x5900)
        ],
        ["-26.00", "0.00", "6.50", "26.00"]
    );
    assert_eq!(
        [show("DTUN", 0), show("DTUN", 0x4f40), show("DTUN", 0x7f00)],
        ["0.00", "79.25", "127.00"]
    );
    assert_eq!(
        [show("MIX", 0), show("MIX", 0x4f40), show("MIX", 0x7f00)],
        ["-64", "15", "63"]
    );
    assert_eq!(
        [
            show("RTOC", 0),
            show("RTOC", 0x300),
            show("RTOC", 0xb00),
            show("RTOC", 0x1200)
        ],
        ["0.25", "1.00", "9.00", "16.0"]
    );
    assert_eq!(
        [show("RTOA", 0x1580), show("RTOA", 0x2300)],
        ["6.00", "16.0"]
    );
    assert_eq!(
        [
            show("RTOB", 0),
            show("RTOB", 120),
            show("RTOB", 0x1c0),
            show("RTOB", 720)
        ],
        ["0.25/0.25", "1.00/1.00", "13.0/9.00", "16.0/16.0"]
    );
    assert_eq!(
        [
            show("PHRT", 0),
            show("PHRT", 0x100),
            show("PHRT", 0x280),
            show("PHRT", 0x400)
        ],
        ["OFF", "ALL", "C", "A+B2"]
    );
    assert_eq!([show("ATRG", 0), show("ATRG", 0x100)], ["OFF", "ON"]);
    let d = load(&MACHINES[1]);
    let drum = |short: &str, nth: usize, v: i32| {
        let r = d.rs.iter().filter(|r| r.short == short).nth(nth).unwrap();
        render(
            Format::new(r.display as u8, r.flags as u8, r.arg),
            v,
            r.max,
            List::empty(),
        )
    };
    assert_eq!(
        [
            drum("RATIO", 0, 0),
            drum("RATIO", 0, 0x200),
            drum("RATIO", 1, 0x800),
            drum("RATIO", 0, 0x4f40),
            drum("RATIO", 0, 0x7f00)
        ],
        ["0.001", "0.500", "2.0", "19.81", "31.75"]
    );
    assert_eq!(
        [
            drum("DEC", 0, 0),
            drum("DEC", 0, 0x4f40),
            drum("END", 0, 0x4000)
        ],
        ["0.0", "79.2", "64.0"]
    );
    assert_eq!(
        [
            drum("DEC", 2, 0x7f00),
            drum("DEC", 2, 0x4f40),
            drum("N.DEC", 0, 0x4000)
        ],
        ["INF", "79.25", "64.00"]
    );
    assert_eq!(
        [
            drum("PH.C", 0, 0x5b00),
            drum("ALGO", 0, 0x600),
            drum("TRAN", 0, 0x7c00)
        ],
        ["91", "7", "124.00"]
    );
}

#[test]
fn every_row_answers_its_cc_and_nrpn_and_writes_them_out() {
    for m in &MACHINES {
        let l = load(m);
        for r in l.rs.iter().filter(|r| r.at != AT_TUNE) {
            let code = if r.at == AT_EXT {
                code_of(r.index)
            } else {
                0x800 + r.index as u32
            };
            let c = ctl_of(r);
            let (cc_word, nrpn_word) = c.table_words();
            if r.cc >= 0 {
                assert_eq!(
                    l.table.midi_code(TY, MIDI_CC, r.cc as u32),
                    code,
                    "{} {}: CC {} in",
                    m.module,
                    r.short,
                    r.cc
                );
                assert_eq!(
                    cc_word,
                    (r.cc as u32) << 16 | 0xffff,
                    "{} {}: CC out word",
                    m.module,
                    r.short
                );
            } else {
                assert_eq!(cc_word, u32::MAX, "{} {}: no CC", m.module, r.short);
            }
            if r.nrpn >= 0 {
                assert_eq!(
                    l.table.midi_code(TY, MIDI_NRPN, r.nrpn as u32),
                    code,
                    "{} {}: NRPN in",
                    m.module,
                    r.short
                );
                assert_eq!(
                    nrpn_word, r.nrpn as u32,
                    "{} {}: NRPN out word",
                    m.module, r.short
                );
            }
        }
    }
}

/// A firmware `Sound`, big enough for the slice table.
fn sound() -> Vec<u8> {
    vec![0u8; OFFSET + ENTRIES * ENTRY + 16]
}

/// The stock loader's rule for one slice entry (finding 174 §1.1): word 2 stays only when `loop <= end - 0x90 && start < loop`, else it becomes word 0.
fn stock_save_load(s: &[u8]) -> Vec<u8> {
    let mut t = s.to_vec();
    for e in 0..ENTRIES {
        let o = OFFSET + e * ENTRY;
        let w =
            |k: usize| u32::from_be_bytes(t[o + 4 * k..o + 4 * k + 4].try_into().unwrap()) as i32;
        let (start, end, lp) = (w(0), w(1), w(2));
        if !(lp <= end.wrapping_sub(0x90) && start < lp) {
            let w0 = t[o..o + 4].to_vec();
            t[o + 8..o + 12].copy_from_slice(&w0);
        }
    }
    t
}

#[test]
fn every_extended_row_keeps_its_value_through_save_load_copy_and_machine_change() {
    for m in &MACHINES {
        let l = load(m);
        let rows = l.table.rows(TY);
        let ext: Vec<&FmRow> = l.rs.iter().filter(|r| r.at == AT_EXT).collect();
        let mut s = sound();
        let slab = unsafe { Slab::of_sound(s.as_mut_ptr()) };
        for r in &ext {
            assert_eq!(
                unsafe { slab.get(TY, rows, r.index) },
                r.def,
                "{} {}: a new sound has the default",
                m.module,
                r.short
            );
        }
        // every row at each of its values, all rows at once: the value of row i is the i-th value of the list rotated by the row
        for k in 0..4 {
            for r in &ext {
                let vs = values(r);
                unsafe { slab.set(TY, rows, r.index, vs[(k + r.index) % 4]) };
            }
            let saved = stock_save_load(&s);
            let copy = saved.clone(); // a sound copy and paste is the stock copy of the Sound object
            for (what, bytes) in [("a save and load", &saved), ("a sound copy", &copy)] {
                let mut b = bytes.clone();
                let back = unsafe { Slab::of_sound(b.as_mut_ptr()) };
                for r in &ext {
                    let want = values(r)[(k + r.index) % 4];
                    assert_eq!(
                        unsafe { back.get(TY, rows, r.index) },
                        want,
                        "{} {}: {what}",
                        m.module,
                        r.short
                    );
                }
            }
        }
        // out of range is clamped to the row
        for r in &ext {
            unsafe { slab.set(TY, rows, r.index, r.max + 0x100) };
            assert_eq!(
                unsafe { slab.get(TY, rows, r.index) },
                r.max,
                "{} {}: clamped",
                m.module,
                r.short
            );
        }
        // machine change: another machine with rows, then back: the defaults, as the DN2's machine select loads them
        let other = [Row::new(0, 0x7f00, 0x1100, Format::new(0, 0, 0), NO_LIST); 3];
        unsafe { slab.retype(TY + 1, &other) };
        assert_eq!(unsafe { slab.get(TY + 1, &other, 0) }, 0x1100);
        unsafe { slab.retype(TY, rows) };
        for r in &ext {
            assert_eq!(
                unsafe { slab.get(TY, rows, r.index) },
                r.def,
                "{} {}: away and back",
                m.module,
                r.short
            );
        }
    }
}

fn lane_block() -> Vec<u8> {
    let mut b = vec![0u8; COUNTS + TRACKS * STEPS];
    for i in 0..LANES * LANE {
        b[i] = 0xff;
    }
    b
}

#[test]
fn every_extended_row_takes_a_lock_that_plays_saves_loads_copies_and_clears() {
    for m in &MACHINES {
        let l = load(m);
        // the rows the DN2 can lock: every row with a knob (the macro rows have none on the DN2 either)
        let ext: Vec<&FmRow> =
            l.rs.iter()
                .filter(|r| r.at == AT_EXT && r.knob != NO_KNOB)
                .collect();
        let mut b = lane_block();
        let lanes = unsafe { Lanes::of_block(b.as_mut_ptr()) }.unwrap();
        let (track, step) = (3u32, 9u32);
        for r in &ext {
            let x = FIRST + r.index as u32;
            let v = values(r)[3];
            assert!(
                unsafe { lanes.set(track, step, x, v) },
                "{} {}: a lock",
                m.module,
                r.short
            );
            assert_eq!(
                unsafe { lanes.get(track, step, x) },
                v,
                "{} {}: the lock reads back",
                m.module,
                r.short
            );
            assert!(!unsafe { lanes.has(track, step + 1, x) });
            let id = id::of_index(x).unwrap();
            assert_eq!(
                id::index_of(id),
                Some(x),
                "{} {}: its storage id",
                m.module,
                r.short
            );
        }
        // the trig's locks at playback: each in effect on the track until the next trig
        let mut live = Box::new(Live::new());
        unsafe { lanes.each_at(track, step, |x, v| live.hold(track, x, v)) };
        for r in &ext {
            assert_eq!(
                live.held(track, r.index),
                Some(values(r)[3]),
                "{} {}: in effect at playback",
                m.module,
                r.short
            );
        }
        live.release_locks(track);
        assert!(
            ext.iter().all(|r| live.held(track, r.index).is_none()),
            "{}: the next trig",
            m.module
        );
        // the pattern's save (stock converter, then the ids) and load (stock loader skips them, then the hook)
        let mut saved = b[..LANES * LANE].to_vec();
        unsafe { lanes.save(saved.as_mut_ptr()) };
        let mut c = lane_block();
        let loaded = unsafe { Lanes::of_block(c.as_mut_ptr()) }.unwrap();
        unsafe { loaded.load(saved.as_ptr()) };
        let mut d = lane_block();
        let other = unsafe { Lanes::of_block(d.as_mut_ptr()) }.unwrap();
        unsafe { other.copy_track_from(&loaded, track, 5) };
        for r in &ext {
            let x = FIRST + r.index as u32;
            assert_eq!(
                unsafe { loaded.get(track, step, x) },
                values(r)[3],
                "{} {}: saved and loaded",
                m.module,
                r.short
            );
            assert_eq!(
                unsafe { other.get(5, step, x) },
                values(r)[3],
                "{} {}: track copy",
                m.module,
                r.short
            );
        }
        for r in &ext {
            assert!(
                unsafe { lanes.clear(track, step, FIRST + r.index as u32) },
                "{} {}: clear",
                m.module,
                r.short
            );
        }
        assert!(
            b[..LANES * LANE].chunks(LANE).all(|l| l[0] == 0xff),
            "{}: every lane free again",
            m.module
        );
    }
}

#[test]
fn an_lfo_moves_exactly_the_rows_the_digitone_ii_lets_it_and_clamps_as_it_does() {
    for m in &MACHINES {
        let l = load(m);
        let rows = l.table.rows(TY);
        let mut mods = Box::new(Modulation::new());
        for r in l.rs.iter().filter(|r| r.at == AT_EXT) {
            let x = FIRST + r.index as u32;
            let row = &rows[r.index];
            assert_eq!(
                row.ctl().is_mod(),
                r.lfo,
                "{} {}: a DEST list entry exactly when the DN2 mask is set",
                m.module,
                r.short
            );
            for (lfo, base) in [(0u32, r.def), (2, r.min), (1, r.max)] {
                mods.set_lfo(1, lfo, x, 0x0123);
                let small = mods.value(1, r.index, base, Some(row));
                mods.set_lfo(1, lfo, x, i32::MAX / 2);
                let up = mods.value(1, r.index, base, Some(row));
                mods.set_lfo(1, lfo, x, i32::MIN / 2);
                let down = mods.value(1, r.index, base, Some(row));
                mods.set_lfo(1, lfo, 0x10, 0); // the LFO back on a stock row
                if r.lfo {
                    assert_eq!(
                        small,
                        (base + 0x123).clamp(0, 0x7f00),
                        "{} {}",
                        m.module,
                        r.short
                    );
                    assert_eq!(
                        (up, down),
                        (0x7f00, 0),
                        "{} {}: clamped to 0..0x7f00, as the DN2's stock pass (finding 186 §3)",
                        m.module,
                        r.short
                    );
                } else {
                    assert_eq!(
                        (small, up, down),
                        (base, base, base),
                        "{} {}: no LFO",
                        m.module,
                        r.short
                    );
                }
            }
        }
    }
}

#[test]
fn every_row_reaches_its_halfword_of_the_dsp_block() {
    for m in &MACHINES {
        let l = load(m);
        let mut out = Box::new(Out::new_for_test());
        let ext_value = |e: u32| 0x1000 + e as i32;
        let stock_value = |j: u32| 0x2000 + j as i32;
        unsafe { out.fill(2, TY, l.dsp.as_ptr(), ext_value, stock_value, 120 * 120) };
        let (hw, n) = out.track(2);
        for r in &l.rs {
            let want = match r.at {
                AT_EXT => 0x1000 + r.index as u16,
                AT_PARAM => 0x2000 + [26u16, 27, 31, 32, 33, 34][r.index],
                _ => 0x4000,
            };
            assert_eq!(
                hw[r.slot - 25],
                want,
                "{} {}: halfword {}",
                m.module,
                r.short,
                r.slot - 25
            );
        }
        let used: Vec<usize> = l.rs.iter().map(|r| r.slot - 25).collect();
        for k in 0..m.dsp_count as usize {
            if !used.contains(&k) {
                assert_eq!(hw[k], 0, "{}: halfword {k} without a row", m.module);
            }
        }
        assert_eq!(hw[42], TY as u16, "{}: the type word", m.module);
        assert_eq!(
            n,
            if m.tempo { 46 } else { 44 },
            "{}: the halfwords sent",
            m.module
        );
        if m.tempo {
            assert_eq!(
                f32::from_bits(hw[44] as u32 | (hw[45] as u32) << 16),
                120.0,
                "the tempo word"
            );
        }
    }
}

#[test]
fn every_knob_of_the_four_syn_pages_is_one_row_and_no_row_is_on_two_knobs() {
    for m in &MACHINES {
        let l = load(m);
        let mut seen = BTreeMap::new();
        for r in l.rs.iter().filter(|r| r.knob != NO_KNOB) {
            assert!(
                (0..4).contains(&r.page) && (0..8).contains(&r.knob),
                "{} {}",
                m.module,
                r.short
            );
            assert!(
                seen.insert((r.page, r.knob), r.short.clone()).is_none(),
                "{}: page {} knob {} twice",
                m.module,
                r.page,
                r.knob
            );
        }
        // FM TONE: 30 knobs (SYN3 H and SYN4 E empty, as the DN2); FM DRUM: 30 (SYN3 E and F empty)
        assert_eq!(seen.len(), 30, "{}: knobs", m.module);
    }
}
