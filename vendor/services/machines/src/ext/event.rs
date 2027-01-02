//! The lock entries of a trig event (finding 174 §1.3; finding 179): the stock collector `0x400d6916` writes the count at `+8` and `(s16 index, s16 value)` entries
//! of 8 bytes from `+0x14`; the events come from a pool made for `0x8e` entries, and stock fills at most `0x47`. `append` adds the extended locks of the step behind
//! the stock ones; `split` hands the stock applier (`0x400d9368`, which has no index bound and would write an extended index into the next track's mirror) only
//! the stock entries: it moves them to the front and answers their number.
use super::lanes::extended;

/// The count, the first entry, an entry's size and the entries an event holds.
pub const COUNT: usize = 8;
pub const ENTRIES: usize = 0x14;
pub const ENTRY: usize = 8;
pub const CAPACITY: usize = 0x8e;

/// One trig event's lock entries.
pub struct Event {
    base: *mut u8,
}

unsafe fn rd32(p: *const u8) -> u32 {
    dkrt_abi::mem::rd32(p)
}

impl Event {
    /// The event at `p`; `None` for null.
    ///
    /// # Safety
    /// `p` is null or a firmware trig event of `CAPACITY` entries.
    pub unsafe fn at(p: *mut u8) -> Option<Event> {
        (!p.is_null()).then_some(Event { base: p })
    }

    /// The number of entries.
    pub unsafe fn count(&self) -> usize {
        (rd32(self.base.add(COUNT)) as usize).min(CAPACITY)
    }

    /// Set the active length after retaining the stock prefix of a split event.
    ///
    /// # Safety
    /// The event is writable and `n` does not exceed the number of valid entries.
    pub unsafe fn set_count(&self, n: usize) {
        dkrt_abi::mem::wr32(self.base.add(COUNT), n as u32);
    }

    fn entry(&self, i: usize) -> *mut u8 {
        unsafe { self.base.add(ENTRIES + i * ENTRY) }
    }

    /// Entry `i`: `(index, value)`.
    pub unsafe fn get(&self, i: usize) -> (i32, i32) {
        let p = self.entry(i);
        (
            ((*p as u16) << 8 | *p.add(1) as u16) as i16 as i32,
            ((*p.add(2) as u16) << 8 | *p.add(3) as u16) as i16 as i32,
        )
    }

    unsafe fn put(&self, i: usize, index: i32, value: i32) {
        let p = self.entry(i);
        *p = (index >> 8) as u8;
        *p.add(1) = index as u8;
        *p.add(2) = (value >> 8) as u8;
        *p.add(3) = value as u8;
    }

    /// Add `(x, value)` behind the entries; false when the event is full.
    pub unsafe fn append(&self, x: u32, value: i32) -> bool {
        let n = self.count();
        if n >= CAPACITY {
            return false;
        }
        self.put(n, x as i32, value);
        self.set_count(n + 1);
        true
    }

    /// Move the stock entries (index `< 0x47`) to the front, in order, the others behind them, and answer the number of stock entries; `f` gets each extended entry.
    /// The count stays: the caller gives the stock applier the stock part and puts the count back.
    pub unsafe fn split(&self, mut f: impl FnMut(u32, i32)) -> usize {
        // in place (the applier runs in the audio interrupt: no buffer on its stack); a stock entry behind extended ones moves down past them
        let n = self.count();
        let mut stock = 0;
        for i in 0..n {
            let (x, v) = self.get(i);
            if (0..0x47).contains(&x) {
                for j in (stock..i).rev() {
                    let (y, w) = self.get(j);
                    self.put(j + 1, y, w);
                }
                self.put(stock, x, v);
                stock += 1;
            } else if x >= 0 && extended(x as u32) {
                f(x as u32, v);
            }
        }
        stock
    }
}

#[cfg(test)]
mod tests;
