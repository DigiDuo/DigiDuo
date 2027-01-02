//! The native pages of the machine page, served by the file (RC4-3, D8): the hooks of the machine page call the entries `dks_native_*` below, which look the page up in the owner's
//! `PageTable` and run the logic of `native_page/` over the firmware. This file is the firmware's side only: the view's fields and vtable, the stock draw routines on the bitmaps,
//! the content's callbacks. The page table is the owner's; a page is cloned out of it before its callbacks run, because a callback may call back into the file.
//!
//! One UI task draws and turns, so the clipped bitmap, its header and the canvas the content draws on are statics (as in the image's adapter: the planes are 1.7 KiB, too big
//! for a UI stack). A host build has no firmware: the firmware calls are no-ops.
use crate::fw::DkFw;
use core::ffi::c_void;
use core::mem::transmute;
use core::ptr::{addr_of, addr_of_mut, null_mut, read_volatile};
use dkrt_abi::fw::Fw;
use dkrt_svc_machines::info::{w, DKRT_MF_TAB};
use dkrt_svc_machines::native_page::{
    draw_page, overlay_page, target, turn_page, Bitmap, Canvas, Clipped, Content, Draw, Event,
    Frame, NativePage, PageEvent, Stock, Surface, View,
};
use dkrt_svc_rt::Outside;

/// Offsets in the machine page's view (the same on both devices): the selected page, the browser's sounds, the track reference and the sounds of the kit.
const VIEW_PAGE: usize = 0x90;
const VIEW_LIBRARY: usize = 0x68;
const VIEW_TRACK_REF: usize = 0x74;
const VIEW_SOUNDS: usize = 0x78;
/// Offsets in the encoder event: the 1-based encoder, the detents and the coarse byte.
const EV_CONTROL: usize = 0xc;
const EV_DELTA: usize = 0x10;
const EV_COARSE: usize = 0x14;

unsafe fn word(base: *const u8, off: usize) -> u32 {
    read_volatile(base.add(off) as *const u32)
}

/// The firmware calls the native pages make. Each is a no-op with the neutral answer where the firmware has no such function (address 0, `guard.rs`) and on the host.
#[cfg(target_arch = "m68k")]
mod fwcall {
    use crate::guard::call_if_bound;

    pub unsafe fn machine_type_slotmap(view: *const u8) -> i32 {
        call_if_bound(dkfw::machine::current_track_type as usize, -1, || {
            dkfw::machine::current_track_type(view as *mut u8)
        })
    }
    pub unsafe fn sound_index(view: *const u8) -> u32 {
        call_if_bound(dkfw::page::native_sound_index as usize, 0, || {
            dkfw::page::native_sound_index(view as *mut u8)
        })
    }
    pub unsafe fn library_sound(sounds: *const u8, index: u32) -> *const u8 {
        call_if_bound(
            dkfw::page::native_library_sound as usize,
            core::ptr::null(),
            || dkfw::page::native_library_sound(sounds as *mut u8, index) as *const u8,
        )
    }
    pub unsafe fn track_sound(sounds: *const u8, track: u32) -> *const u8 {
        call_if_bound(
            dkfw::page::native_track_sound as usize,
            core::ptr::null(),
            || dkfw::page::native_track_sound(sounds as *mut u8, track) as *const u8,
        )
    }
    pub unsafe fn alloc(bytes: u32) -> *mut u8 {
        call_if_bound(dkfw::mem::new as usize, core::ptr::null_mut(), || {
            dkfw::mem::new(bytes)
        })
    }
    pub unsafe fn release(p: *mut u8) {
        call_if_bound(dkfw::mem::free as usize, (), || dkfw::mem::free(p))
    }
    pub unsafe fn invalidate(view: *const u8) {
        call_if_bound(dkfw::view::invalidate as usize, (), || {
            dkfw::view::invalidate(view as *mut u8)
        })
    }
    pub unsafe fn fill_rect(bitmap: *mut u8, x0: i32, y0: i32, x1: i32, y1: i32, color: i32) {
        call_if_bound(dkfw::draw::fill_rect as usize, (), || {
            dkfw::draw::fill_rect(bitmap, x0, y0, x1, y1, color)
        })
    }
    pub unsafe fn blit(dst: *mut u8, src: *mut u8, x: i32) {
        call_if_bound(dkfw::draw::blit as usize, (), || {
            dkfw::draw::blit(dst, src, x, 0, 0)
        })
    }
    /// `%s` of `text` (NUL-terminated) in the native font at (x, y).
    pub unsafe fn text(bitmap: *mut u8, x: i32, y: i32, text: *const u8) {
        let font = core::ptr::read_volatile(
            core::ptr::addr_of!(dkfw::page::NATIVE_FONT_OPERAND) as *const u32
        ) as *mut u8;
        call_if_bound(dkfw::text::draw_fmt as usize, (), || {
            dkfw::text::draw_fmt(bitmap, font, x, y, 0, b"%s\0".as_ptr(), text);
        })
    }
}
#[cfg(not(target_arch = "m68k"))]
mod fwcall {
    pub unsafe fn machine_type_slotmap(_: *const u8) -> i32 {
        -1
    }
    pub unsafe fn sound_index(_: *const u8) -> u32 {
        0
    }
    pub unsafe fn library_sound(_: *const u8, _: u32) -> *const u8 {
        core::ptr::null()
    }
    pub unsafe fn track_sound(_: *const u8, _: u32) -> *const u8 {
        core::ptr::null()
    }
    pub unsafe fn alloc(_: u32) -> *mut u8 {
        core::ptr::null_mut()
    }
    pub unsafe fn release(_: *mut u8) {}
    pub unsafe fn invalidate(_: *const u8) {}
    pub unsafe fn fill_rect(_: *mut u8, _: i32, _: i32, _: i32, _: i32, _: i32) {}
    pub unsafe fn blit(_: *mut u8, _: *mut u8, _: i32) {}
    pub unsafe fn text(_: *mut u8, _: i32, _: i32, _: *const u8) {}
}

/// The machine type of the selected sound of the view, as the image's `mf_native_type` gave it. A device whose type reader is hooked (the image gives the copy of the stock
/// reader, `READER_REAL`) takes the sound of the browser or the track and reads its type with that copy; the other asks the firmware's track type function.
unsafe fn machine_type(view: *const u8) -> i32 {
    let reader = read_volatile((addr_of!(DKRT_MF_TAB) as *const u32).add(w::READER_REAL));
    if reader == 0 {
        return fwcall::machine_type_slotmap(view);
    }
    let index = fwcall::sound_index(view);
    let sound = if index < 0x80 {
        fwcall::library_sound(word(view, VIEW_LIBRARY) as *const u8, index)
    } else {
        let track = crate::fw::view_track(word(view, VIEW_TRACK_REF) as usize);
        fwcall::track_sound(word(view, VIEW_SOUNDS) as *const u8, track)
    };
    let read: unsafe extern "C" fn(*const u8) -> u32 = transmute(reader as usize);
    read(sound) as i32
}

/// The firmware view of the machine page, with the page's firmware handle: made only from the [`Outside`] token (`with_page`), so its reads never run inside the owner.
struct FwView(*const u8, DkFw);
impl View for FwView {
    fn page_index(&self) -> u32 {
        unsafe { word(self.0, VIEW_PAGE) }
    }
    fn native_type(&self) -> i32 {
        unsafe { machine_type(self.0) }
    }
    fn track(&self) -> u32 {
        unsafe { self.1.view_track(word(self.0, VIEW_TRACK_REF) as usize) }
    }
    fn value(&self, code: u32) -> i32 {
        self.displayed_word(code).0
    }
    fn displayed_word(&self, code: u32) -> (i32, bool) {
        crate::fw::display_value(&self.1, self.0 as usize, code)
    }
    fn invalidate(&self) {
        unsafe { fwcall::invalidate(self.0) }
    }
}

/// The maker of the [`FwView`] of `view` for [`with_page`].
fn fw_view(view: *const u8) -> impl FnOnce(&Outside) -> FwView {
    move |out| FwView(view, DkFw::new(out))
}

// The clipped bitmap the content draws on and the header the stock draw routines read it by (statics: see the module doc).
static mut CLIPPED: Clipped = Clipped::empty();
static mut BITMAP: Bitmap = Bitmap::empty();
/// The canvas the content's `text` and `fill_rect` callbacks reach (they take no context): set for the length of one draw callback.
static mut CURRENT: *mut c_void = null_mut();

/// What the content draws on: the stock text and rectangle routines over the clipped bitmap.
struct FwSurface {
    vptr: u32,
}
impl Surface for FwSurface {
    fn prepare(&mut self, clipped: &mut Clipped) {
        unsafe { *addr_of_mut!(BITMAP) = Bitmap::over(clipped, self.vptr) };
    }

    fn text(&mut self, x: i32, y: i32, text: &[u8]) {
        // bounded to 32 bytes by the canvas; the stock routine wants a C string
        let mut c = [0u8; 33];
        c[..text.len().min(32)].copy_from_slice(&text[..text.len().min(32)]);
        unsafe { fwcall::text(addr_of_mut!(BITMAP).cast(), x, y, c.as_ptr()) }
    }
    fn fill_rect(&mut self, x0: i32, y0: i32, x1: i32, y1: i32, color: i32) {
        unsafe { fwcall::fill_rect(addr_of_mut!(BITMAP).cast(), x0, y0, x1, y1, color) }
    }
}

/// The firmware canvas the clipped bitmap is composited onto.
struct FwStock {
    canvas: *mut u8,
}
impl Stock for FwStock {
    fn fill_rect(&mut self, x0: i32, y0: i32, x1: i32, y1: i32, color: i32) {
        unsafe { fwcall::fill_rect(self.canvas, x0, y0, x1, y1, color) }
    }
    fn blit(&mut self, clipped: &Clipped, origin_x: u32) {
        // the planes are the static `CLIPPED`, which `clipped` is
        debug_assert!(core::ptr::eq(clipped, addr_of!(CLIPPED)));
        unsafe { fwcall::blit(self.canvas, addr_of_mut!(BITMAP).cast(), origin_x as i32) }
    }
}

/// One UI task delivers turns and draws. Consume the last control once,
/// leaving the stock edit path and its parameter-lock handling untouched.
// A redraw may arrive after the user has already changed tracks or pages.
static mut TURN: Option<(u32, u32, u32)> = None;

/// The frame the content's draw callback reads, on a word boundary.
#[repr(C, align(4))]
struct FrameBytes([u8; dkrt_svc_machines::native_page::FRAME_BYTES], u32, u32, u32);

unsafe extern "C" fn canvas_text(x: i32, y: i32, text: *const u8) {
    let Some(canvas) = (CURRENT as *mut Canvas<'static, FwSurface>).as_mut() else {
        return;
    };
    if text.is_null() {
        return;
    }
    let mut n = 0;
    while n < 32 && *text.add(n) != 0 {
        n += 1;
    }
    canvas.text(x, y, core::slice::from_raw_parts(text, n));
}

unsafe extern "C" fn canvas_fill(x0: i32, y0: i32, x1: i32, y1: i32, color: i32) {
    if let Some(canvas) = (CURRENT as *mut Canvas<'static, FwSurface>).as_mut() {
        canvas.fill_rect(x0, y0, x1, y1, color);
    }
}

/// The callbacks of a module's page: `draw(arg, frame)` and `event(arg, event)`, or without `arg` for a page that has none.
struct FwContent {
    page_index: u32,
}
impl Content<FwSurface> for FwContent {
    fn draw(&mut self, page: &NativePage, frame: &Frame, canvas: &mut Canvas<'_, FwSurface>) {
        let mut bytes = FrameBytes(
            frame.to_bytes(
                canvas_text as *const () as usize as u32,
                canvas_fill as *const () as usize as u32,
            ),
            0,
            0,
            frame.locked_words(),
        );
        bytes.0[4..8].copy_from_slice(&(core::mem::size_of::<FrameBytes>() as u32).to_be_bytes());
        unsafe {
            if page.knob_overlay() {
                if let Some((track, index, knob)) = TURN {
                    if track == frame.track() && index == self.page_index {
                        bytes.2 = knob;
                    }
                    TURN = None;
                }
                bytes.1 = (*addr_of!(BITMAP)).pixels();
            }
            CURRENT = canvas as *mut Canvas<'_, FwSurface> as *mut c_void;
            match page.arg() {
                Some(arg) => {
                    let f: unsafe extern "C" fn(u32, *const u8) = transmute(page.draw() as usize);
                    f(arg, bytes.0.as_ptr());
                }
                None => {
                    let f: unsafe extern "C" fn(*const u8) = transmute(page.draw() as usize);
                    f(bytes.0.as_ptr());
                }
            }
            CURRENT = null_mut();
        }
    }
    fn event(&mut self, page: &NativePage, track: u32, control: u32, delta: i32, coarse: bool) {
        let ev = PageEvent::new(track, control, delta, coarse);
        let at = &ev as *const PageEvent as *const u8;
        unsafe {
            match page.arg() {
                Some(arg) => {
                    let f: unsafe extern "C" fn(u32, *const u8) = transmute(page.event() as usize);
                    f(arg, at);
                }
                None => {
                    let f: unsafe extern "C" fn(*const u8) = transmute(page.event() as usize);
                    f(at);
                }
            }
        }
    }
}

/// The page and type the machine page `view` shows, read from the firmware: a plain read, made before the owner is entered (a stock getter may enter the owner again through a
/// hook).
#[inline(never)]
unsafe fn target_of(view: *const u8) -> Option<(u32, i32)> {
    target(|| word(view, VIEW_PAGE), || machine_type(view))
}

/// One owner entry for a hook (`Owner::step`) over the `target` read before it: `decide` looks that one page up in the table and takes a copy of it, and `act`, with the owner
/// idle, makes the view from the [`Outside`] token and runs `f` on it and the page. `None` without a target or an owner, as every hook of the file; `f` gets `None` when the
/// target has no native page.
pub fn with_page<V, R>(
    target: Option<(u32, i32)>,
    make: impl FnOnce(&Outside) -> V,
    f: impl FnOnce(V, Option<NativePage>) -> R,
) -> Option<R> {
    crate::DK_SVC_OWNER.step(
        target?,
        |m, (index, ty)| m.pages().lookup(index, ty).cloned(),
        |page, out| f(make(out), page),
    )
}

/// The firmware view of `view` and the native page it shows: the one owner entry of the hooks (`with_page` over the view read first), a single copy of the code.
#[inline(never)]
fn fw_page(view: *const u8) -> Option<(FwView, Option<NativePage>)> {
    // SAFETY: `view` is the machine page's view the firmware passed to the hook
    let t = unsafe { target_of(view) };
    with_page(t, fw_view(view), |v, page| (v, page))
}

/// The page the view shows, if it is a native one, cloned out of the owner's table. The view is read first, outside the owner, then the table is entered once. `None` also
/// without an owner.
pub fn selected(view: &impl View) -> Option<NativePage> {
    let t = target(|| view.page_index(), || view.native_type());
    with_page(t, |_| view, |_, page| page).flatten()
}

/// The draw hook (`mf_draw_hook`): 0 resumes the stock draw, 1 the page is drawn, 2 asks for the stock draw first and `dks_native_overlay` after it.
#[no_mangle]
pub unsafe extern "C" fn dks_native_draw(view: *const u8, canvas: *mut u8) -> u32 {
    let Some((v, Some(page))) = fw_page(view) else {
        return Draw::Stock as u32;
    };
    let vptr = word(canvas, 0);
    draw_page(
        &page,
        &v,
        &mut FwSurface { vptr },
        &mut FwStock { canvas },
        &mut *addr_of_mut!(CLIPPED),
        &mut FwContent { page_index: v.page_index() },
    ) as u32
}

/// The second half of an overlay page, after the stock draw.
#[no_mangle]
pub unsafe extern "C" fn dks_native_overlay(view: *const u8, canvas: *mut u8) {
    let Some((v, Some(page))) = fw_page(view) else {
        return;
    };
    let vptr = word(canvas, 0);
    overlay_page(
        &page,
        &v,
        &mut FwSurface { vptr },
        &mut FwStock { canvas },
        &mut *addr_of_mut!(CLIPPED),
        &mut FwContent { page_index: v.page_index() },
    );
}

/// The parameter code of an encoder on the page the view shows: -1 resumes the stock mapper.
pub fn code(view: &impl View, encoder: u32) -> i32 {
    let t = target(|| view.page_index(), || view.native_type());
    with_page(
        t,
        |_| view,
        |_, page| page.map_or(-1, |p| p.encoder_code(encoder)),
    )
    .unwrap_or(-1)
}

/// The parameter code of an encoder (`mf_code_hook`): -1 resumes the stock mapper.
#[no_mangle]
pub unsafe extern "C" fn dks_native_code(view: *const u8, encoder: u32) -> i32 {
    // The mapper is called for each knob on each redraw. It only
    // returns a number and never calls module code. Read the target
    // first, then use the binding in place while the owner is held.
    let Some((index, ty)) = target_of(view) else {
        return -1;
    };
    binding(index, ty, encoder, false)
}

/// Share one lookup between redraws, encoder turns and Control All.
/// Knob-only callers skip a missing page on a synth, and leave ordinary
/// machine pages to the firmware.
#[inline(never)]
fn binding(index: u32, ty: i32, encoder: u32, knobs_only: bool) -> i32 {
    crate::DK_SVC_OWNER.run(-1, |m| {
        let pages = m.pages();
        match pages.lookup(index, ty) {
            Some(p) if !knobs_only || p.knob_overlay() => p.encoder_code(encoder),
            None if knobs_only && pages.knobs_complete(ty as u32) => 0,
            _ => -1,
        }
    })
}

// The panel batches encoder deltas. A final batch can reach SRC after
// TRK goes down to select another track. Keep that encoder local for
// one batch (40 ms at 1500 blocks/s), without delaying the edit.
// The UI task decides once per turn, before stock walks the track mask.
#[cfg(target_arch = "m68k")]
static mut LOCAL_TRACK: u32 = u32::MAX;

#[cfg(target_arch = "m68k")]
unsafe fn route_turn(view: *const u8, control: u32, ty: i32) {
    extern "C" { fn dk_time_blocks() -> u32; }
    static mut LAST: [u32; 8] = [0; 8];
    LOCAL_TRACK = u32::MAX;
    if !(16..=19).contains(&ty) || !(1..=8).contains(&control) {
        return;
    }
    let now = dk_time_blocks();
    let last = &mut LAST[control as usize - 1];
    if dkfw::input::key_down(16) == 0 {
        *last = now;
    } else if *last != 0 && now.wrapping_sub(*last) < 60 {
        LOCAL_TRACK = crate::fw::view_track(word(view, VIEW_TRACK_REF) as usize);
    }
}

/// Control All edits the kit even while a sound lock plays. Use the target
/// track's own binding at the visible page and encoder. The stock caller
/// still handles the track mask, range, undo and parameter write.
#[cfg(target_arch = "m68k")]
#[no_mangle]
pub unsafe extern "C" fn dks_control_all(view: *const u8, track: u32, encoder: u32) -> i32 {
    if encoder >= 8 {
        return -1;
    }
    if LOCAL_TRACK != u32::MAX && LOCAL_TRACK != track { return 0; }
    let Some(ty) = crate::ext::kit_type(track) else {
        return -1;
    };
    let index = word(view, VIEW_PAGE);
    binding(index, ty as i32, encoder, true)
}

/// The number of pages of machine type `ty`, given `ordinary` pages of its own.
#[no_mangle]
pub unsafe extern "C" fn dks_native_page_count(ty: u32, ordinary: u32) -> u32 {
    crate::DK_SVC_OWNER
        .with(|m| m.pages().page_count(ty, ordinary))
        .unwrap_or(ordinary)
}

/// Offsets of the page vector of a parameter page view (finding 50): begin, end, capacity, 4-byte entries.
const VIEW_PAGES_BEGIN: usize = 0x7c;
const VIEW_PAGES_CAP: usize = 0x84;

/// Room in the page vector of `view` for `count` entries (`mf_srcpage`, before it sets the vector's length): a vector made with fewer gets a new buffer of `count` entries from
/// the firmware's allocator, the old entries copied and the rest copies of the first (only the count is read), the old buffer freed. Answers the entries there is room for.
#[no_mangle]
pub unsafe extern "C" fn dks_native_page_room(view: *mut u8, count: u32) -> u32 {
    let begin = word(view, VIEW_PAGES_BEGIN);
    let cap = word(view, VIEW_PAGES_CAP).wrapping_sub(begin) / 4;
    if count <= cap || begin == 0 {
        return count.min(cap);
    }
    let new = fwcall::alloc(4 * count);
    if new.is_null() {
        return cap;
    }
    let old = begin as usize as *const u32;
    for i in 0..count as usize {
        let v = read_volatile(old.add(if (i as u32) < cap { i } else { 0 }));
        core::ptr::write_volatile((new as *mut u32).add(i), v);
    }
    let at = |off: usize| view.add(off) as *mut u32;
    core::ptr::write_volatile(at(VIEW_PAGES_BEGIN), new as u32);
    core::ptr::write_volatile(at(VIEW_PAGES_BEGIN + 4), new as u32 + 4 * cap);
    core::ptr::write_volatile(at(VIEW_PAGES_CAP), new as u32 + 4 * count);
    fwcall::release(begin as usize as *mut u8);
    count
}

/// The page descriptor the firmware reads for page `page` of machine type `ty`, or 0.
#[no_mangle]
pub unsafe extern "C" fn dks_native_descriptor(ty: u32, page: u32) -> u32 {
    crate::DK_SVC_OWNER
        .with(|m| {
            m.pages()
                .page(ty, page)
                .map_or(0, |p| p.descriptor_ptr() as usize as u32)
        })
        .unwrap_or(0)
}

/// The turn of an encoder on a native page: nonzero when the page consumed it. Runs outside the owner.
pub unsafe fn turn(view: *const u8, ev: *const u8) -> u32 {
    // Knob pages only use PARAM bindings. Do not copy their entire
    // descriptor onto the UI stack for each live-recorded turn.
    let Some((index, ty)) = target_of(view) else { return 0 };
    let control = word(ev, EV_CONTROL);
    #[cfg(target_arch = "m68k")]
    route_turn(view, control, ty);
    let code = binding(index, ty, control.wrapping_sub(1), true);
    if code >= 0 {
        // FM Tone SRC 1 F–H use the full encoder movement with their
        // own Digitone step classes. Keep the reduced ratio sensitivity.
        let full = ty == 16 && index == 0 && (6..=8).contains(&control);
        if !full && (16..=19).contains(&ty) && code > 0 && *ev.add(EV_COARSE) == 0 {
            let d = word(ev, EV_DELTA) as i32;
            let slower = d / 2 + d % 2;
            core::ptr::write_volatile(ev.add(EV_DELTA).cast_mut().cast::<i32>(), slower);
        }
        TURN = if code > 0 {
            Some((crate::fw::view_track(word(view, VIEW_TRACK_REF) as usize), index, control))
        } else {
            None
        };
        return (code == 0) as u32;
    }
    let Some((v, Some(page))) = fw_page(view) else {
        return 0;
    };
    let event = Event {
        control: word(ev, EV_CONTROL),
        delta: word(ev, EV_DELTA) as i32,
        coarse: *ev.add(EV_COARSE) != 0,
    };
    TURN = if page.knob_overlay() {
        Some((v.track(), index, event.control))
    } else {
        None
    };
    turn_page(&page, &v, &event, &mut FwContent { page_index: index })
}
