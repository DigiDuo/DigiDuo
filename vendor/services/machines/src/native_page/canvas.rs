use super::surface::Surface;

pub const WIDTH: u32 = 99;
pub const WIDE_WIDTH: u32 = 107;
pub const HEIGHT: i32 = 53;
pub const ORIGIN_X: u32 = 25;
/// Words of one plane at the widest canvas: `width * ceil(height / 32)`.
pub const PLANE_WORDS: usize = WIDE_WIDTH as usize * 2;
pub const MASK_WORDS: usize = WIDE_WIDTH as usize * 2;

/// The two working planes of the clipped bitmap. Plane 1 is the write mask of the blit: it starts opaque and keeps the rounded-up band transparent.
pub struct Clipped {
    width: u32,
    plane0: [u32; PLANE_WORDS],
    plane1: [u32; PLANE_WORDS],
}
impl Clipped {
    /// Zeroed planes: the state of a static before its first `reset`.
    pub const fn empty() -> Self {
        Clipped {
            width: 0,
            plane0: [0; PLANE_WORDS],
            plane1: [0; PLANE_WORDS],
        }
    }
    pub fn new(width: u32) -> Self {
        let mut c = Clipped::empty();
        c.reset(width);
        c
    }
    /// Clears both planes for a page of `width` and makes the write mask opaque (the rounded-up band stays transparent). The planes keep their address, which the surface
    /// the content draws on holds.
    pub fn reset(&mut self, width: u32) {
        self.width = width;
        self.plane0 = [0; PLANE_WORDS];
        self.plane1 = [0; PLANE_WORDS];
        self.set_opaque_mask();
    }
    pub(super) fn set_opaque_mask(&mut self) {
        for x in 0..self.width as usize {
            self.plane1[2 * x] = u32::MAX;
            self.plane1[2 * x + 1] = u32::MAX << (64 - HEIGHT as u32);
        }
    }
    /// Plane 0 and plane 1 as the firmware's bitmap points at them.
    pub fn plane_ptrs(&mut self) -> [*mut u32; 2] {
        [self.plane0.as_mut_ptr(), self.plane1.as_mut_ptr()]
    }
    pub fn width(&self) -> u32 {
        self.width
    }
    pub fn plane0(&self) -> &[u32; PLANE_WORDS] {
        &self.plane0
    }
    pub fn plane1(&self) -> &[u32; PLANE_WORDS] {
        &self.plane1
    }
    /// An overlay page composites only what it filled: the mask replaces the write mask of the blit.
    pub(super) fn use_mask(&mut self, mask: &[u32; MASK_WORDS]) {
        let n = self.width as usize * 2;
        self.plane1[..n].copy_from_slice(&mask[..n]);
    }
}

/// Add a clipped rectangle to the mask, with two bottom-origin band words per column.
fn mask_rect(mask: &mut [u32], x0: i32, y0: i32, x1: i32, y1: i32) {
    let first = HEIGHT - 1 - y1;
    let last = HEIGHT - 1 - y0;
    let low = if first < 32 {
        (u32::MAX >> first) & (u32::MAX << (31 - last.min(31)))
    } else {
        0
    };
    let high = if last >= 32 {
        (u32::MAX >> (first - 32).max(0)) & (u32::MAX << (63 - last))
    } else {
        0
    };
    for x in x0..=x1 {
        mask[2 * x as usize] |= low;
        mask[2 * x as usize + 1] |= high;
    }
}

/// What the content callback draws on: top-origin local coordinates, clipped to the page canvas, drawn into the bitmap bottom-origin.
pub struct Canvas<'a, S: Surface> {
    surface: &'a mut S,
    width: u32,
    overlay: bool,
    mask: &'a mut [u32; MASK_WORDS],
}
impl<'a, S: Surface> Canvas<'a, S> {
    pub(super) fn new(
        surface: &'a mut S,
        width: u32,
        overlay: bool,
        mask: &'a mut [u32; MASK_WORDS],
    ) -> Self {
        Canvas {
            surface,
            width,
            overlay,
            mask,
        }
    }
    pub fn width(&self) -> u32 {
        self.width
    }
    pub(super) fn needs_mask(&self) -> bool {
        self.overlay
    }
    pub fn text(&mut self, x: i32, y: i32, text: &[u8]) {
        if x < 0 || x >= self.width as i32 || !(0..HEIGHT).contains(&y) {
            return;
        }
        let end = text
            .iter()
            .take(32)
            .position(|&b| b == 0)
            .unwrap_or(text.len().min(32));
        self.surface.text(x, HEIGHT - 1 - y, &text[..end]);
    }
    pub fn fill_rect(&mut self, mut x0: i32, mut y0: i32, mut x1: i32, mut y1: i32, color: i32) {
        if x0 > x1 {
            core::mem::swap(&mut x0, &mut x1);
        }
        if y0 > y1 {
            core::mem::swap(&mut y0, &mut y1);
        }
        let w = self.width as i32;
        if x1 < 0 || y1 < 0 || x0 >= w || y0 >= HEIGHT {
            return;
        }
        let (x0, y0, x1, y1) = (x0.max(0), y0.max(0), x1.min(w - 1), y1.min(HEIGHT - 1));
        if self.overlay {
            if x0 == 0 && y0 == 0 && x1 == w - 1 && y1 == HEIGHT - 1 {
                self.overlay = false; // The whole canvas will use an opaque blit.
            } else {
                mask_rect(self.mask, x0, y0, x1, y1);
            }
        }
        self.surface.fill_rect(
            x0,
            HEIGHT - 1 - y1,
            x1,
            HEIGHT - 1 - y0,
            (color != 0) as i32,
        );
    }
}

#[cfg(test)]
mod tests;
