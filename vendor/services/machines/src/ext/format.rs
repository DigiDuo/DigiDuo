//! The display of an extended row's value: one generic class per kind of the Digitone II's formatters (findings 163 §1 and 165 §2), with the row's own argument; the
//! text and ratio lists are the module's (a text record), never the firmware's. A firmware formatter is `fmt(value, buf)` (T1 `+0x34`); the service gives each row a
//! thunk that names the row and lands in [`Format::render`].
//!
//! Classes (`Format::class`), with `a` the row's argument and `v` the raw s16 value:
//! - `INT`: `(v >> 8) + a` (ALGO shows `+1`);
//! - `SIGNED`: `(v - a) >> 8` with a sign (`-64..+63` around `a = 0x4000`);
//! - `DEC2`: `v - a` in 8.8 with two decimals (`-26.00`, `127.00`; a value of 1 to 7 raw above zero shows `0.01`, as the Digitone II's), `INF` at the row's maximum when the flag `INF` is set (finding 182: the FM DRUM decays);
//! - `DEC1`: `v - a` in 8.8 with one decimal (`0.1` for 1 to 7 raw), `INF` at the row's maximum when the flag `INF` is set;
//! - `ONOFF`: `OFF` for `v >> 8 == 0`, else `ON`;
//! - `TEXT`: entry `(v >> 8) + a` of the row's list (clamped to the list);
//! - `PAIR`: `i = v >> 1`, entries `i % n` and `i / n` of a list of `n`, as `x/y` (the RATIO B pair);
//! - `MILLI`: `((v * 2000) >> 15) - 1000` thousandths, `-1.000..+0.999` (the ratio offsets);
//! - `RATIO`: `N = ((v * 0x7cff) >> 15) + 1` shown as `N / 1000` (the FM DRUM ratio).
//!
//! The flag `SIGN` puts `+` before a positive number of `SIGNED`, `DEC2` and `MILLI`.

/// The classes.
pub mod class {
    pub const INT: u8 = 0;
    pub const SIGNED: u8 = 1;
    pub const DEC2: u8 = 2;
    pub const DEC1: u8 = 3;
    pub const ONOFF: u8 = 4;
    pub const TEXT: u8 = 5;
    pub const PAIR: u8 = 6;
    pub const MILLI: u8 = 7;
    pub const RATIO: u8 = 8;
    /// The number of classes: a class at or above it is refused at load.
    pub const COUNT: u8 = 9;
}

/// The flags.
pub mod flag {
    pub const SIGN: u8 = 1;
    pub const INF: u8 = 2;
    pub const ALL: u8 = SIGN | INF;
}

/// The longest text a formatter writes, with its NUL (the firmware's buffers are larger).
pub const TEXT_MAX: usize = 16;

/// How a row shows its value. `list` is the row's text list (NUL-separated entries), empty for the numeric classes.
#[derive(Clone, Copy, Default, PartialEq, Eq, Debug)]
pub struct Format {
    class: u8,
    flags: u8,
    arg: i32,
}

impl Format {
    pub const fn new(class: u8, flags: u8, arg: i32) -> Format {
        Format { class, flags, arg }
    }

    pub fn class(&self) -> u8 {
        self.class
    }

    /// Whether the class takes a text list.
    pub fn wants_list(&self) -> bool {
        self.class == class::TEXT || self.class == class::PAIR
    }

    /// The text of value `v` of a row whose maximum is `max`, written NUL-terminated into `out` (cut to fit); returns its length without the NUL.
    pub fn render(&self, v: i32, max: i32, list: List<'_>, out: &mut [u8]) -> usize {
        let mut w = Out::new(out);
        let sign = self.flags & flag::SIGN != 0;
        if self.class == class::INT {
            w.int((v >> 8) + self.arg);
        } else if self.class == class::SIGNED {
            w.signed((v - self.arg) >> 8, sign);
        } else if self.class == class::DEC2 && self.flags & flag::INF != 0 && v >= max {
            w.text(b"INF");
        } else if self.class == class::DEC2 {
            let d = v - self.arg;
            w.sign_of(d, sign);
            let a = d.unsigned_abs();
            w.int((a >> 8) as i32);
            w.byte(b'.');
            w.digits(fraction(a, 100), 2);
        } else if self.class == class::DEC1 {
            if self.flags & flag::INF != 0 && v >= max {
                w.text(b"INF");
            } else {
                let d = v - self.arg;
                w.sign_of(d, false);
                let a = d.unsigned_abs();
                w.int((a >> 8) as i32);
                w.byte(b'.');
                w.digits(fraction(a, 10), 1);
            }
        } else if self.class == class::ONOFF {
            w.text(if v >> 8 != 0 { b"ON" } else { b"OFF" });
        } else if self.class == class::TEXT {
            w.text(list.entry_clamped((v >> 8).saturating_add(self.arg)));
        } else if self.class == class::PAIR {
            let n = list.len().max(1) as i32;
            let i = (v >> 1).max(0);
            w.text(list.entry_clamped(i % n));
            w.byte(b'/');
            w.text(list.entry_clamped(i / n));
        } else if self.class == class::MILLI {
            let d = ((v * 2000) >> 15) - 1000;
            if d <= -1000 {
                w.text(b"-1.000");
            } else {
                w.sign_of(d, sign);
                let a = d.unsigned_abs() as i32;
                w.int(a / 1000);
                w.byte(b'.');
                w.digits(a % 1000, 3);
            }
        } else if self.class == class::RATIO {
            let n = ((v * 0x7cff) >> 15) + 1;
            w.int(n / 1000);
            w.byte(b'.');
            if n % 1000 == 0 {
                w.byte(b'0');
            } else if n / 1000 <= 9 {
                w.digits(n % 1000, 3);
            } else {
                w.digits(n % 1000 / 10, 2);
            }
        }
        w.end()
    }
}

/// The decimals of `a` (8.8) in `scale` (100 or 10), at least one for `0 < a <= 7`: the Digitone II's two formatters (`0x400e305a`, `0x400e30e8`) show a value
/// just above zero as `0.01` / `0.1`, never as zero (finding 186 §1).
fn fraction(a: u32, scale: u32) -> i32 {
    let f = ((a & 0xff) * scale >> 8) as i32;
    if a > 0 && a <= 7 {
        f.max(1)
    } else {
        f
    }
}

/// A text list: entries separated by NUL bytes, `count` of them.
#[derive(Clone, Copy)]
pub struct List<'a> {
    bytes: &'a [u8],
    count: usize,
}

impl<'a> List<'a> {
    pub const fn new(bytes: &'a [u8], count: usize) -> List<'a> {
        List { bytes, count }
    }
    pub const fn empty() -> List<'static> {
        List {
            bytes: &[],
            count: 0,
        }
    }
    pub fn len(&self) -> usize {
        self.count
    }
    pub fn is_empty(&self) -> bool {
        self.count == 0
    }
    /// Entry `i`, `None` past the list.
    pub fn entry(&self, i: usize) -> Option<&'a [u8]> {
        if i >= self.count {
            return None;
        }
        self.bytes.split(|&b| b == 0).nth(i)
    }
    /// Entry `i` clamped to the list; `?` for an empty list.
    fn entry_clamped(&self, i: i32) -> &'a [u8] {
        if self.count == 0 {
            return b"?";
        }
        let i = (i.max(0) as usize).min(self.count - 1);
        self.entry(i).unwrap_or(b"?")
    }
    /// Whether the list holds `count` entries, each 1 to `TEXT_MAX / 2` printable bytes.
    pub fn valid(&self) -> bool {
        if self.count == 0 {
            return false;
        }
        let mut seen = 0;
        for part in self.bytes.split(|&b| b == 0) {
            if seen == self.count {
                break;
            }
            if part.is_empty()
                || part.len() > TEXT_MAX / 2
                || !part.iter().all(|c| (0x20..0x7f).contains(c))
            {
                return false;
            }
            seen += 1;
        }
        seen == self.count
    }
}

/// A bounded text writer: it keeps room for the NUL.
struct Out<'a> {
    buf: &'a mut [u8],
    n: usize,
}

impl<'a> Out<'a> {
    fn new(buf: &'a mut [u8]) -> Out<'a> {
        Out { buf, n: 0 }
    }
    fn byte(&mut self, c: u8) {
        if self.n + 1 < self.buf.len() {
            self.buf[self.n] = c;
            self.n += 1;
        }
    }
    fn text(&mut self, t: &[u8]) {
        for &c in t {
            self.byte(c);
        }
    }
    /// `n` with exactly `width` digits (leading zeros).
    fn digits(&mut self, n: i32, width: u32) {
        let mut d = 10i32.pow(width.saturating_sub(1));
        let n = n.unsigned_abs() as i32;
        while d > 0 {
            self.byte(b'0' + (n / d % 10) as u8);
            d /= 10;
        }
    }
    fn int(&mut self, n: i32) {
        if n < 0 {
            self.byte(b'-');
        }
        let a = n.unsigned_abs();
        let mut d = 1u32;
        while a / d >= 10 {
            d *= 10;
        }
        while d > 0 {
            self.byte(b'0' + (a / d % 10) as u8);
            d /= 10;
        }
    }
    fn sign_of(&mut self, n: i32, plus: bool) {
        if n < 0 {
            self.byte(b'-');
        } else if n > 0 && plus {
            self.byte(b'+');
        }
    }
    fn signed(&mut self, n: i32, plus: bool) {
        self.sign_of(n, plus);
        self.int(n.unsigned_abs() as i32);
    }
    fn end(self) -> usize {
        if !self.buf.is_empty() {
            self.buf[self.n] = 0;
        }
        self.n
    }
}

#[cfg(test)]
mod tests;
