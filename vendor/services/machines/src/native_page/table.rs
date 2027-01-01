use super::page::{NativePage, PageSpec, ENCODERS, FLAG_STOCK_OVERLAY, FLAG_WIDE_CANVAS};
use super::view::View;

/// The machine types a module can have pages for: the run-time types the image reserves (`[limits] machine_rows` of the device data), numbered from `first`.
pub const TYPES: usize = dkrt_sdk::limits::MACHINE_ROWS;

/// The pages a machine type can have: the replacement pair (mode 2), or up to five knob pages (mode 3, `KNOB_PAGE` records).
pub const PAGES: u32 = 5;
/// The modes of a type: append-only v1, the replacement pair v2, knob pages.
pub const MODE_V2: u8 = 2;
pub const MODE_KNOBS: u8 = 3;

/// The page index and machine type of the page a view shows, read through the two getters: `None` when it shows a page past the knob-page limit. The one
/// place of this rule: the table's `selected` and the service file's hooks, which read before the owner is entered, take it.
pub fn target(
    page_index: impl FnOnce() -> u32,
    native_type: impl FnOnce() -> i32,
) -> Option<(u32, i32)> {
    let index = page_index();
    if index >= PAGES {
        return None;
    }
    Some((index, native_type()))
}

/// The registered pages by machine type and page index (0 or 1; 0 to 4 for knob pages), the mode of each type (`MODE_*`), the page count a knob-page type declared and the count of
/// live pages. A type is the position in the reserved range: `first` is the number of the first reserved type, a type below it or past the range has no pages.
pub struct PageTable {
    first: u32,
    pages: [[NativePage; PAGES as usize]; TYPES],
    modes: [u8; TYPES],
    counts: [u8; TYPES],
    armed: u32,
}
impl Default for PageTable {
    fn default() -> Self {
        Self::new(0)
    }
}
impl PageTable {
    /// An empty table for the reserved types from number `first`.
    pub const fn new(first: u32) -> Self {
        const E: NativePage = NativePage::empty();
        const ROW: [NativePage; PAGES as usize] = [E; PAGES as usize];
        PageTable {
            first,
            pages: [ROW; TYPES],
            modes: [0; TYPES],
            counts: [0; TYPES],
            armed: 0,
        }
    }
    pub fn armed(&self) -> bool {
        self.armed != 0
    }
    /// The number of the first reserved type: set once at `start`, before any page is registered.
    pub fn set_first(&mut self, first: u32) {
        self.first = first;
    }
    /// The slot of machine type `ty`, if it is one of the reserved types.
    fn slot(&self, ty: u32) -> Option<usize> {
        let at = ty.checked_sub(self.first)? as usize;
        (at < TYPES).then_some(at)
    }
    /// Registers a page. `Err(())` is the C adapter's -1.
    #[allow(clippy::too_many_arguments)]
    pub fn register(
        &mut self,
        ty: u32,
        index: u32,
        mode: u8,
        flags: u32,
        title: &[u8],
        draw: u32,
        event: u32,
        bindings: &[[u32; 3]; ENCODERS],
        words: &[u32],
        arg: u32,
        with_arg: bool,
    ) -> Result<(), ()> {
        let Some(at) = self.slot(ty) else {
            return Err(());
        };
        if flags & !(FLAG_STOCK_OVERLAY | FLAG_WIDE_CANVAS) != 0
            || (flags != 0 && mode != 2)
            || (flags & FLAG_STOCK_OVERLAY != 0 && index != 0)
            || (flags & FLAG_WIDE_CANVAS != 0 && index != 1)
            || self.slot(ty).is_none()
            || index >= 2
            || mode == MODE_KNOBS
            || draw == 0
            || event == 0
            || self.pages[at][index as usize].live()
            || (self.modes[at] != 0 && self.modes[at] != mode)
            || words.len() > 8
            // C indexes `params` and the descriptor with the encoder position unchecked, so a PARAM past H writes outside both; the table refuses it before it writes anything
            || bindings.iter().any(|b| b[0] == 1 && b[2] as usize >= ENCODERS)
        {
            return Err(());
        }
        let slot = &mut self.pages[at][index as usize];
        *slot = NativePage::build(&PageSpec {
            title,
            flags,
            draw,
            event,
            bindings,
            words,
            arg,
            with_arg,
        });
        slot.anchor();
        self.modes[at] = mode;
        self.armed += 1;
        Ok(())
    }
    /// Registers knob page `index` of `count` pages of type `ty`: the stock knob draw shows `codes` (one per encoder, 0: none) under an optional overlay.
    pub fn register_knobs(
        &mut self,
        ty: u32,
        index: u32,
        count: u32,
        title: &[u8],
        codes: &[u32; ENCODERS],
        draw: u32,
    ) -> Result<(), ()> {
        let Some(at) = self.slot(ty) else {
            return Err(());
        };
        if count == 0
            || count > PAGES
            || index >= count
            || (self.modes[at] != 0 && self.modes[at] != MODE_KNOBS)
            || (self.counts[at] != 0 && self.counts[at] as u32 != count)
            || self.pages[at][index as usize].live()
        {
            return Err(());
        }
        let first = self.pages[at][0].bindings()[0][1];
        if index > 0 {
            let previous = &mut self.pages[at][index as usize - 1];
            if previous.draw() != 0 {
                previous.share_next(codes);
            }
        }
        let slot = &mut self.pages[at][index as usize];
        *slot = NativePage::knobs(title, codes, draw);
        if draw != 0 {
            slot.shared_control(first);
        }
        slot.anchor();
        self.modes[at] = MODE_KNOBS;
        self.counts[at] = count as u8;
        self.armed += 1;
        Ok(())
    }
    /// Whether a knob-page type has every page of its count (the load checks the records; this is the table's own view).
    pub fn knobs_complete(&self, ty: u32) -> bool {
        self.slot(ty).is_some_and(|at| {
            self.modes[at] == MODE_KNOBS
                && self.pages[at][..self.counts[at] as usize]
                    .iter()
                    .all(|p| p.live())
        })
    }
    pub fn remove(&mut self, ty: u32) {
        let Some(at) = self.slot(ty) else {
            return;
        };
        for page in &mut self.pages[at] {
            if page.live() {
                *page = NativePage::empty();
                self.armed -= 1;
            }
        }
        self.modes[at] = 0;
        self.counts[at] = 0;
    }
    pub fn page_count(&self, ty: u32, ordinary: u32) -> u32 {
        match self.slot(ty).map(|at| (self.modes[at], self.counts[at])) {
            Some((MODE_V2, _)) => 2,
            Some((MODE_KNOBS, n)) => n as u32,
            Some((m, _)) if m != 0 => ordinary + 1,
            _ => ordinary,
        }
    }
    pub fn page(&self, ty: u32, index: u32) -> Option<&NativePage> {
        let p = self.pages[self.slot(ty)?].get(index as usize)?;
        p.live().then_some(p)
    }
    /// The page the view shows, if it is a native one.
    pub fn selected(&self, view: &impl View) -> Option<&NativePage> {
        // nothing registered: this method does not read the view. The service file's hooks read the machine type on every draw and turn of the machine page, registered or not (accepted)
        if !self.armed() {
            return None;
        }
        let (index, ty) = target(|| view.page_index(), || view.native_type())?;
        self.lookup(index, ty)
    }
    /// The page of a view that showed page `index` of machine type `ty` (a negative type is none): the lookup of [`PageTable::selected`] over values the caller read from the
    /// firmware before it entered the owner.
    pub fn lookup(&self, index: u32, ty: i32) -> Option<&NativePage> {
        if index >= PAGES || ty < 0 {
            return None;
        }
        self.page(ty as u32, index)
    }
    /// The parameter code of encoder `encoder`: -1 resumes the stock mapper, 0 is a consumed mapping for LOCAL or unused.
    pub fn code(&self, view: &impl View, encoder: u32) -> i32 {
        let Some(page) = self.selected(view) else {
            return -1;
        };
        page.encoder_code(encoder)
    }
}

#[cfg(test)]
mod tests;
