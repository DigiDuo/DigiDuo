//! The extended rows over the firmware (finding 175): the entries the getter, setter and formatter hooks of `hooks-dt2.s` call. They read the static table of the rows
//! (`ext::table`, written by the owner at a load) and never enter the owner, because the firmware reads a sound's values from other tasks too. A sound of a type without
//! extended rows, or an index past its rows, reads 0 and writes nothing, as the stock bound did.
use dkrt_svc_machines::ext::dsp;
use dkrt_svc_machines::ext::event::Event;
use dkrt_svc_machines::ext::glide::{glide, Refresh};
use dkrt_svc_machines::ext::id;
use dkrt_svc_machines::ext::lanes::{Lanes, STEPS, TRACKS};
use dkrt_svc_machines::ext::live::live;
use dkrt_svc_machines::ext::modulation::{
    lfo_contribution, modulation, CONFIG_OFF, CONFIG_STRIDE, KEY,
};
use dkrt_svc_machines::ext::record;
use dkrt_svc_machines::ext::slab::{Slab, FIRST, MAX};
use dkrt_svc_machines::ext::table;

/// The machine type of a firmware `Sound` (the byte at `+0xa2`).
const SOUND_TYPE: usize = 0xa2;
/// The room a formatter may use of the firmware's buffer.
const FORMAT_BYTES: usize = 16;

unsafe fn sound_type(sound: *const u8) -> u32 {
    *sound.add(SOUND_TYPE) as u32
}

/// Value `index` (an extended mirror index) of `sound`: the slab's value or the row's default; 0 for anything else.
#[no_mangle]
pub unsafe extern "C" fn dks_ext_get(sound: *mut u8, index: u32) -> i32 {
    let Some(e) = index.checked_sub(FIRST) else {
        return 0;
    };
    if sound.is_null() {
        return 0;
    }
    let ty = sound_type(sound);
    Slab::of_sound(sound).get(ty, table().rows(ty), e as usize)
}

/// Store value `index` of `sound`, clamped to its row; nothing for a type or index without a row.
#[no_mangle]
pub unsafe extern "C" fn dks_ext_set(sound: *mut u8, index: u32, value: i32) {
    let Some(e) = index.checked_sub(FIRST) else {
        return;
    };
    if sound.is_null() {
        return;
    }
    let ty = sound_type(sound);
    Slab::of_sound(sound).set(ty, table().rows(ty), e as usize, value as i16 as i32);
    // the stored value is in effect on the tracks that play the sound: no turn or CC of before stays over it (a paste, a randomise; finding 188 L8)
    for t in 0..TRACKS as u32 {
        if active_sound(t) == sound {
            live().forget_turn(t, e as usize);
        }
    }
}

/// The text of `value` for reserved parameter row `k` into the firmware's buffer `buf`; an empty text for a row that shows no extended row.
#[no_mangle]
pub unsafe extern "C" fn dks_ext_format(k: u32, value: i32, buf: *mut u8) {
    if buf.is_null() {
        return;
    }
    let out = core::slice::from_raw_parts_mut(buf, FORMAT_BYTES);
    match table().format_of(k as usize) {
        Some((format, list, max)) => {
            format.render(value, max, list, out);
        }
        None => out[0] = 0,
    }
}

// ---- modulation and MIDI of the extended rows (finding 182): the entries the DEST list, LFO, mod-source, MIDI and storage hooks of `hooks-dt2.s` call.

/// Synths inherit sample bank and slot codes from the stock machine
/// descriptor, but neither feeds their DSP map. Only expose stock TUNE
/// on machines that actually play that word.
#[no_mangle]
pub unsafe extern "C" fn dks_stock_destination(index: u32, ty: u32) -> u32 {
    let rows = table();
    match index {
        25 => rows.stock_tune(ty) as u32,
        29 | 30 => rows.dsp(ty).is_null() as u32,
        _ => 1,
    }
}

/// The parameter code of extended mirror index `index` for machine type `ty` (the stock index-to-code map `0x400da3a2`, which answers 0 past `0x46`): the row's
/// reserved parameter code, 0 for a type or index without a row. The DEST lists, their validator and the DEST name go through it.
#[no_mangle]
pub unsafe extern "C" fn dks_ext_code(index: u32, ty: u32) -> u32 {
    let Some(e) = index.checked_sub(FIRST) else {
        return 0;
    };
    table().rows(ty).get(e as usize).map_or(0, |r| r.code())
}

/// LFO `lfo` (0..2) of `track` has destination `x` (any index), depth word `depth` and LFO value `value` this block (the LFO pass `0x4013961e`): an extended
/// destination keeps the contribution the stock pass would add (`modulation::lfo_contribution`).
#[no_mangle]
pub unsafe extern "C" fn dks_ext_lfo(track: u32, lfo: u32, x: u32, value: i32, depth: i32) {
    if !table().any() {
        return;
    }
    modulation().set_lfo(track, lfo, x, lfo_contribution(depth, value));
}

/// Before the stock mod sources `0x400d9508(block)` of vector 191: each track's entries with a destination past the stock indexes leave the per-block copy of its
/// mod config, and the extended rows' offsets of this block are kept (`Modulation::take`).
#[no_mangle]
pub unsafe extern "C" fn dks_ext_mods(block: *mut u8) {
    if block.is_null() || !table().any() {
        return;
    }
    for t in 0..TRACKS {
        #[cfg(target_arch = "m68k")]
        noise_response(t, block);
        let config = block.add(CONFIG_OFF + CONFIG_STRIDE * t);
        modulation().take(t as u32, config, |s| mod_source(t, s));
    }
}

// N.MOD is stock mirror word 34 in DigiDuo's Swarmer. Shorten its
// smoothing before modulation. Never write the kit, locks or the
// stock accumulator. Trigs and locks that jump stay sample-aligned.
#[cfg(target_arch = "m68k")]
unsafe fn noise_response(t: usize, block: *mut u8) {
    extern "C" { static mf_track_state: u8; }
    static mut PREVIOUS: [u16; TRACKS] = [0xffff; TRACKS];
    let last = &mut (*core::ptr::addr_of_mut!(PREVIOUS))[t];
    let sound = active_sound(t as u32);
    if sound.is_null() || sound_type(sound) != 19 {
        *last = 0xffff;
        return;
    }
    let state = core::hint::black_box(core::ptr::addr_of!(mf_track_state) as usize);
    let offset = MIRROR + 0x8e * t + 2 * 34;
    let target = core::ptr::read_volatile((state + offset) as *const u16);
    let word = block.add(offset).cast::<u16>();
    let current = core::ptr::read_volatile(word);
    if *last > 0x7f00 || current == target || target > 0x7f00 {
        *last = current;
    } else {
        let delta = target as i32 - *last as i32;
        *last = (if delta.abs() < 4 { target as i32 } else { *last as i32 + delta / 4 }) as u16;
        core::ptr::write_volatile(word, *last);
    }
}

/// Read a mod source only when the config names an extended destination (finding 182 §1).
#[cfg(target_arch = "m68k")]
unsafe fn mod_source(t: usize, source: usize) -> i16 {
    extern "C" {
        static mf_mod_vel: u8;
        static mf_mod_key: u8;
        static mf_mod_src: u8;
    }
    if source == KEY {
        let key = core::hint::black_box(core::ptr::addr_of!(mf_mod_key) as usize);
        let k = core::ptr::read_volatile((key + 4 * t) as *const i32);
        return ((k >> 8) - 0x3c00) as i16;
    }
    let base = if source == 0 {
        core::hint::black_box(core::ptr::addr_of!(mf_mod_vel) as usize)
    } else {
        core::hint::black_box(core::ptr::addr_of!(mf_mod_src) as usize) + (4 - source) * 0x20
    };
    core::ptr::read_volatile((base + 2 * t) as *const i16)
}
#[cfg(not(target_arch = "m68k"))]
unsafe fn mod_source(_: usize, _: usize) -> i16 {
    let _ = KEY;
    0
}

/// The modulated value of extended row `e` on `track` this block (the seam of S4): the value in effect (`dks_ext_value`) plus the row's LFO contributions and
/// mod-source offsets, clamped to the row's range, for a row with the `MOD` flag. Valid after the LFO pass of the block (`0x4002e922` in vector 191).
#[no_mangle]
pub unsafe extern "C" fn dks_ext_mod_value(track: u32, e: u32) -> i32 {
    let base = dks_ext_value(track, e);
    let sound = active_sound(track);
    let row = if sound.is_null() {
        None
    } else {
        table().rows(sound_type(sound)).get(e as usize)
    };
    modulation().value(track, e as usize, base, row)
}

/// The block's DSP pass (stage S4, finding 184), after the stock LFO pass of vector 191 (the hook on its call `0x4002e91c`; `block` is the block `0x80005b50` the stock
/// pass modulated, `tempo` the clock's tempo word it got, BPM x 120): the DSP block of every track whose sound has a `DSP_MAP` goes into core/dsp-link's table. An
/// extended row's value glides as the stock words do (`ext::glide`, finding 186 §3) before its modulation.
/// Stock mirror index j of track t is the halfword at `block + 0x22 + 0x8e t + 2 j` (finding 174 §1.4).
#[no_mangle]
pub unsafe extern "C" fn dks_ext_block(block: *const u8, tempo: u32) {
    let Some(out) = dsp::out() else {
        return;
    };
    // no machine with extended rows or a DSP map: the stock interrupt's timing (finding 190 §2); a block left by an unloaded one is withdrawn
    if !table().any() {
        for t in 0..TRACKS {
            if out.track(t).1 != 0 {
                glide().invalidate(t);
            }
            out.clear(t);
        }
        return;
    }
    for t in 0..TRACKS {
        let sound = active_sound(t as u32);
        let (ty, map) = if sound.is_null() || block.is_null() {
            (0, core::ptr::null())
        } else {
            let ty = sound_type(sound);
            (ty, table().dsp(ty))
        };
        if map.is_null() {
            if out.track(t).1 != 0 {
                glide().invalidate(t);
            }
            out.clear(t);
            continue;
        }
        let rows = table().rows(ty);
        let slab = Slab::of_sound(sound);
        let words = block.add(BLOCK_TRACK0 + BLOCK_STRIDE * t);
        // a machine without a TUNE row: the stock TUNE word, which the DSP dispatch adds to every voice's pitch, at its centre in the frame (finding 187 §3), so no
        // value left by another machine, a lock or an LFO on it detunes the machine
        if !table().stock_tune(ty) {
            core::ptr::write_volatile(words.add(2 * STOCK_TUNE_INDEX) as *mut i16, 0x4000);
        }
        // once a track: the slab's header, the rows held by a lock or a turn, whether anything modulates (finding 186 §3: the pass was about 9,900
        // instructions a block for one FM track)
        let stock = |j: u32| core::ptr::read_volatile(words.add(2 * j as usize) as *const i16) as i32;
        let live = live();
        let moving = modulation().active(t);
        let glide = glide();
        // These two ranges are aligned halfwords inside the active Sound and
        // this track's modulated mirror. Never skip an active glide or LFO.
        if live.take_changed(t) || moving {
            glide.invalidate(t);
        } else {
            match glide.refresh(
                t,
                ty,
                tempo,
                &*sound.add(dkrt_svc_machines::ext::slab::OFFSET).cast(),
                &*words.cast(),
            ) {
                Refresh::None => continue,
                Refresh::Stock => {
                    out.refresh_stock(t, map, stock);
                    continue;
                }
                Refresh::Full => {}
            }
        }
        let stored = slab.holds(ty);
        // A temporary turn can last across many trigs. Its value
        // stays in the mirror after the glide reaches its fixed point.
        out.fill(
            t,
            ty,
            map,
            |e| {
                let e = e as usize;
                let Some(row) = rows.get(e) else {
                    return 0;
                };
                let base = if let Some(v) = live.held(t as u32, e) {
                    v
                } else if stored {
                    slab.stored(e)
                } else {
                    row.def()
                };
                // the stock glide of every value in effect, then the mod sources and the LFOs (vector 191's order; finding 186 §3)
                let glided = glide.step(t, e, base);
                if moving {
                    modulation().value(t as u32, e, glided, Some(row))
                } else {
                    glided
                }
            },
            stock,
            tempo,
        );
    }
}

/// The stock block of vector 191 (finding 174 §1.4): track t's 71 halfwords start at `+0x22 + 0x8e t`.
const BLOCK_TRACK0: usize = 0x22;
const BLOCK_STRIDE: usize = 0x8e;
/// The stock TUNE word's mirror index (the DT2 sound parameter table).
const STOCK_TUNE_INDEX: usize = 25;

/// The parameter code that MIDI number `number` (`kind` 0 a CC, 1 an NRPN) names on `track` (the stock lookups `0x400dab9e`, `0x400dac80`, which hold no map for
/// a type past 6): an extended row's or a shown parameter word's of the machine of the sound that plays on the track (the caller's type argument may be a stock
/// type the firmware maps an added one to; it is used only without a sound); 0 for none (the stock lookup answers).
#[no_mangle]
pub unsafe extern "C" fn dks_ext_midi(kind: u32, track: u32, ty: u32, number: u32) -> u32 {
    if track as usize >= TRACKS {
        return 0;
    }
    let sound = active_sound(track);
    let ty = if sound.is_null() {
        ty
    } else {
        sound_type(sound)
    };
    table().midi_code(ty, kind, number)
}

/// The extended mirror index of a saved LFO destination id `id` (a sound's load), 0 for an id that is not an extended row's (the stock table answers).
#[no_mangle]
pub unsafe extern "C" fn dks_ext_dest_in(id: i32) -> u32 {
    id::index_of(id as u8)
        .filter(|_| (0..0x80).contains(&id))
        .unwrap_or(0)
}

/// The storage id of an LFO destination `index` (a sound's save), 0 for an index that is not an extended row's (the stock table answers).
#[no_mangle]
pub unsafe extern "C" fn dks_ext_dest_out(index: i32) -> u32 {
    if index < 0 {
        return 0;
    }
    id::of_index(index as u32).map_or(0, |i| i as u32)
}

/// A saved mod-source entry `src` (depth halfword, id byte) loaded into `dst` (depth, index halfwords; the stock `0x400db2f6`): 1 when its id is an extended
/// row's and it was loaded here, 0 for the stock converter.
#[no_mangle]
pub unsafe extern "C" fn dks_ext_mod_load(dst: *mut u8, src: *const u8) -> u32 {
    if dst.is_null() || src.is_null() {
        return 0;
    }
    let Some(x) = id::index_of(*src.add(2)) else {
        return 0;
    };
    *dst = *src;
    *dst.add(1) = *src.add(1);
    let b = (x as u16).to_be_bytes();
    *dst.add(2) = b[0];
    *dst.add(3) = b[1];
    1
}

/// A mod-source entry `src` (depth, index halfwords) saved into `dst` (depth halfword, id byte; the stock `0x400db328`): 1 when its index is an extended row's,
/// 0 for the stock converter.
#[no_mangle]
pub unsafe extern "C" fn dks_ext_mod_save(dst: *mut u8, src: *const u8) -> u32 {
    if dst.is_null() || src.is_null() {
        return 0;
    }
    let x = i16::from_be_bytes([*src.add(2), *src.add(3)]);
    let Some(i) = (x >= 0).then(|| id::of_index(x as u32)).flatten() else {
        return 0;
    };
    *dst = *src;
    *dst.add(1) = *src.add(1);
    *dst.add(2) = i;
    1
}

// ---- p-locks of the extended rows (finding 179): the entries the lock API, sequencer and storage hooks of `hooks-dt2.s` call. `block` is a pattern's lane block (the
// `PatternParamLocks` object's vtable +0x28, which the hook calls), null when there is none.

/// The lock of extended index `x` on `track` at `step`, -1 for none (the stock lock getter `0x400405ce`).
#[no_mangle]
pub unsafe extern "C" fn dks_lock_get(block: *mut u8, track: u32, step: u32, x: u32) -> i32 {
    match Lanes::of_block(block) {
        Some(l) => l.get(track, step, x),
        None => -1,
    }
}

/// Whether there is that lock (the stock `0x40040424`).
#[no_mangle]
pub unsafe extern "C" fn dks_lock_has(block: *mut u8, track: u32, step: u32, x: u32) -> u32 {
    Lanes::of_block(block).is_some_and(|l| l.has(track, step, x)) as u32
}

/// Lock `x` on `track` at `step` to `value` (the stock `0x40040702`): 1 when it is written, 0 for a bad argument or no free lane. The hook notifies the pattern.
#[no_mangle]
pub unsafe extern "C" fn dks_lock_set(
    block: *mut u8,
    track: u32,
    step: u32,
    x: u32,
    value: i32,
) -> u32 {
    Lanes::of_block(block).is_some_and(|l| l.set(track, step, x, value)) as u32
}

/// Clear that lock (the stock `0x40040822`): 1 when there was one. The hook notifies the pattern.
#[no_mangle]
pub unsafe extern "C" fn dks_lock_clear(block: *mut u8, track: u32, step: u32, x: u32) -> u32 {
    Lanes::of_block(block).is_some_and(|l| l.clear(track, step, x)) as u32
}

/// Where the last trig event of each track was collected from (event, lane block, step): the applier reads the step's extended locks from the lanes again,
/// so a lock made after the event was built is in effect at its first playback (finding 188 M3, 190: the first step after PLAY plays an event built
/// before the lock was turned; the stock lock setter's notice updates only the event's stock entries).
static mut EVENT_SOURCE: [(usize, usize, u32); TRACKS] = [(0, 0, 0); TRACKS];

/// After the stock collector `0x400d6916(track, event, block, _, step)`: the extended locks of the step behind the stock entries of the trig event, and where the
/// event came from.
#[no_mangle]
pub unsafe extern "C" fn dks_lock_collect(track: u32, event: *mut u8, block: *mut u8, step: u32) {
    let (Some(l), Some(ev)) = (Lanes::of_block(block), Event::at(event)) else {
        return;
    };
    l.each_at(track, step, |x, v| {
        ev.append(x, v);
    });
    if let Some(src) = (*core::ptr::addr_of_mut!(EVENT_SOURCE)).get_mut(track as usize) {
        *src = (event as usize, block as usize, step);
    }
}

/// Before the stock applier `0x400d9368(track, event, mirror)`: the extended entries of the event go into effect for `track` (`live`), and the answer is the number
/// of stock entries, which the hook gives the stock applier (it puts the count back after).
#[no_mangle]
pub unsafe extern "C" fn dks_lock_apply(track: u32, event: *mut u8) -> u32 {
    let Some(ev) = Event::at(event) else {
        return 0;
    };
    let live = live();
    let glide = glide();
    // Unlocked steps skip collection and may reuse this event address.
    // Consume the source once and refresh the event's own copy: vector
    // 191 can apply that same event twice before returning it to the pool.
    let fresh = (*core::ptr::addr_of_mut!(EVENT_SOURCE))
        .get_mut(track as usize)
        .filter(|s| s.0 == event as usize)
        .and_then(|src| {
            let (_, block, step) = core::mem::take(src);
            Some((Lanes::of_block(block as *mut u8)?, step))
        });
    let mut hold = |x: u32, v: i32| {
        live.hold(track, x, v);
        // the stock applier writes the locked rows' accumulators: a lock does not glide in (finding 186 §3)
        glide.jump(track as usize, x.wrapping_sub(FIRST) as usize, v);
    };
    if let Some((l, step)) = fresh {
        let stock = ev.split(|_, _| {});
        ev.set_count(stock);
        l.each_at(track, step, |x, v| {
            ev.append(x, v);
            hold(x, v);
        });
        stock as u32
    } else {
        ev.split(hold) as u32
    }
}

/// After the stock restore `0x400d9210(track, mirror, sound)` of a new trig: the track's extended rows take `sound`'s values again, and the glide of every row of
/// its machine starts on the value (`trig_jump`).
#[no_mangle]
pub unsafe extern "C" fn dks_lock_restore(track: u32, sound: *mut u8) {
    // only the rows a lock held, as the stock restore: a CC or a turn stays in effect (finding 188 H1)
    live().release_locks(track);
    trig_jump(track, sound, true);
}

/// After the stock mask clear `0x400d9328` of a new trig on `track` (the trig of a new sound: the stock code copied the whole sound into the mirror and set every
/// stock accumulator on it, `0x4002d438`): its extended rows take the sound's values again and their glide starts on them.
#[no_mangle]
pub unsafe extern "C" fn dks_lock_release(track: u32) {
    // the stock code copies the whole sound into the mirror only when the trig brings another sound (a sound lock, a new kit sound): then a CC or a turn
    // of before is gone too; a trig of the same sound keeps them as it keeps a CC on a stock word (finding 190, `fm-pages`)
    let sound = active_sound(track);
    let last = &mut *core::ptr::addr_of_mut!(LAST_SOUND);
    match last.get_mut(track as usize) {
        // (0: no trig since the load, the sound is the one the turns were made on)
        Some(l) if *l != sound as usize => {
            let changed = *l != 0;
            *l = sound as usize;
            if changed {
                live().release(track);
            } else {
                live().release_locks(track);
            }
        }
        _ => live().release_locks(track),
    }
    trig_jump(track, sound, false);
}

/// The sound of each track's last trig (`dks_lock_release`).
static mut LAST_SOUND: [usize; TRACKS] = [0; TRACKS];

/// A trig on `track`, whose sound is `sound`: the Digitone II loads a voice's row of every value at its note-on, with no glide (finding 187 §1: a note after a
/// change of the sound starts on the new value; a CC or a turn on a held note glides). So every extended row of the machine jumps to its value in effect, and with
/// `stock` the stock words of its `DSP_MAP` too (the stock restore set only the words it gave back; the trig of a new sound sets them all). A lock applied after
/// this jumps to its own value (`dks_lock_apply`). A type without a `DSP_MAP` is left as the stock code leaves it.
unsafe fn trig_jump(track: u32, sound: *mut u8, stock: bool) {
    let t = track as usize;
    if sound.is_null() || t >= TRACKS {
        return;
    }
    let ty = sound_type(sound);
    let map = table().dsp(ty);
    if map.is_null() {
        return;
    }
    let rows = table().rows(ty);
    let slab = Slab::of_sound(sound);
    let glide = glide();
    let live = live();
    for e in 0..rows.len().min(MAX) {
        // the value in effect: a CC or a turn that outlives the trig, else the sound's
        glide.jump(
            t,
            e,
            live.held(track, e).unwrap_or_else(|| slab.get(ty, rows, e)),
        );
    }
    if stock {
        let (count, _, src) = record::dsp(map);
        for k in 0..count {
            let s = *src.add(k);
            if s & record::SRC_STOCK != 0 {
                stock_jump(track, (s & !record::SRC_STOCK) as u32);
            }
        }
    }
}

/// The stock accumulator of mirror index `j` of `track` on the mirror's value (`cf.seq.fn.glide_set`, the stock restore's own write).
#[cfg(target_arch = "m68k")]
unsafe fn stock_jump(track: u32, j: u32) {
    extern "C" {
        static mf_track_state: u8;
        static mf_glide_set: u8;
    }
    let state = core::hint::black_box(core::ptr::addr_of!(mf_track_state) as usize);
    let set = core::hint::black_box(core::ptr::addr_of!(mf_glide_set) as usize);
    if state == 0 || set == 0 {
        return;
    }
    let v = core::ptr::read_volatile(
        (state + MIRROR + 0x8e * track as usize + 2 * j as usize) as *const u16,
    );
    let f: unsafe extern "C" fn(u32, u32, u32) = core::mem::transmute(set);
    f(track, v as u32, j);
}
#[cfg(not(target_arch = "m68k"))]
unsafe fn stock_jump(_: u32, _: u32) {
    let _ = MIRROR;
}

/// The mirror of the playing values in the track state: track t's index j at `+0x22 + 0x8e t + 2 j` (`cf.seq.value.track_state`).
const MIRROR: usize = 0x22;

/// After the stock converter `0x400dc804(saved, block)`: the storage ids of the extended lanes in the saved lanes.
#[no_mangle]
pub unsafe extern "C" fn dks_lock_save(saved: *mut u8, block: *mut u8) {
    if let Some(l) = Lanes::of_block(block) {
        if !saved.is_null() {
            l.save(saved);
        }
    }
}

/// After the stock loader `0x400dc60a(block, saved)`: the extended lanes of the saved lanes, which it skipped.
#[no_mangle]
pub unsafe extern "C" fn dks_lock_load(block: *mut u8, saved: *const u8) {
    if let Some(l) = Lanes::of_block(block) {
        if !saved.is_null() {
            l.load(saved);
        }
    }
}

/// After the stock clear of a step's locks `0x40040962(locks, track, step)` (a trig removed, a step cleared before a paste): the extended locks of that step;
/// 1 when one was cleared (the hook then notifies the pattern).
#[no_mangle]
pub unsafe extern "C" fn dks_lock_clear_step(block: *mut u8, track: i32, step: i32) -> u32 {
    Lanes::of_block(block).is_some_and(|l| l.clear_step(track, step)) as u32
}

/// After the stock recount `0x40040650(locks, track, step)`, which counts only the lanes whose byte 1 is the track: the count with the extended lanes (track
/// clamped as the stock recount does).
#[no_mangle]
pub unsafe extern "C" fn dks_lock_recount(block: *mut u8, track: i32, step: u32) {
    if let Some(l) = Lanes::of_block(block) {
        if (step as usize) < STEPS {
            l.recount(track.clamp(0, TRACKS as i32 - 1) as u32, step);
        }
    }
}

/// After the stock track clear `0x400e5af8(track, _, block, _)`: the extended lanes of the track.
#[no_mangle]
pub unsafe extern "C" fn dks_lock_clear_track(block: *mut u8, track: u32) {
    if let Some(l) = Lanes::of_block(block) {
        l.clear_track(track);
    }
}

/// After the stock track copy `0x40040d68`: the extended lanes of `src_track` in `src` to `dst_track` in `dst`.
#[no_mangle]
pub unsafe extern "C" fn dks_lock_copy_track(
    src: *mut u8,
    dst: *mut u8,
    src_track: u32,
    dst_track: u32,
) {
    if let (Some(s), Some(d)) = (Lanes::of_block(src), Lanes::of_block(dst)) {
        d.copy_track_from(&s, src_track, dst_track);
    }
}

/// After the stock page copy `0x400559a6(_, from, to)` of `track`: its extended locks; 1 when one changed (the hook notifies the pattern).
#[no_mangle]
pub unsafe extern "C" fn dks_lock_copy_page(block: *mut u8, track: u32, from: u32, to: u32) -> u32 {
    Lanes::of_block(block).is_some_and(|l| l.copy_page(track, from, to)) as u32
}

/// After the stock shift `0x40055bd6(_, dir, len)` of `track`: its extended locks; 1 when one moved (the hook notifies the pattern).
#[no_mangle]
pub unsafe extern "C" fn dks_lock_rotate(block: *mut u8, track: u32, dir: i32, len: i32) -> u32 {
    Lanes::of_block(block).is_some_and(|l| l.rotate(track, dir, len)) as u32
}

/// Inside a stock paste from the clipboard `clip`, after its lane loop: the clipboard track's extended locks, steps `from .. from + n`, onto `track`'s steps
/// `to .. to + n` (the stock paste notifies the pattern after).
#[no_mangle]
pub unsafe extern "C" fn dks_lock_paste(
    block: *mut u8,
    clip: *const u8,
    track: u32,
    from: u32,
    to: u32,
    n: u32,
) {
    if let Some(l) = Lanes::of_block(block) {
        l.paste_from(clip, track, from, to, n);
    }
}

/// A knob turn or a temporary set of extended index `x` on `track` puts `value` in effect until the trig of a new sound (the stock mirror write `0x4002d7a4`).
#[no_mangle]
pub unsafe extern "C" fn dks_ext_hold(track: u32, x: u32, value: i32) {
    live().turn(track, x, value);
}

/// The sound's machine changed (the stock machine setter `0x40051712`, after its store of the type): the slab follows the new type (`Slab::retype`).
#[no_mangle]
pub unsafe extern "C" fn dks_ext_retype(sound: *mut u8) {
    if sound.is_null() {
        return;
    }
    let ty = sound_type(sound);
    Slab::of_sound(sound).retype(ty, table().rows(ty));
}

/// The kit sounds in the firmware's kit object (`devices/digitakt-ii.toml` `[fx]` `sound_off`, `sound_stride`) and the active sound pointers in the firmware's track
/// state (`+4 (0x4f3 + t)`, 0 for the kit sound; finding 174 §1.3).
const KIT_SOUND_OFF: usize = 0x34;
const KIT_SOUND_STRIDE: usize = 0x450;
const ACTIVE_SOUND: usize = 4 * 0x4f3;

#[cfg(target_arch = "m68k")]
pub(crate) unsafe fn kit_type(track: u32) -> Option<u32> {
    extern "C" {
        static mf_kit: u8;
    }
    if track >= TRACKS as u32 {
        return None;
    }
    let kit = core::ptr::read_volatile(core::ptr::addr_of!(mf_kit).cast::<usize>());
    (kit != 0).then(|| sound_type((kit + KIT_SOUND_OFF + KIT_SOUND_STRIDE * track as usize) as *const u8))
}

/// The sound that plays on `track`: the active sound pointer (a sound lock's pool sound), else the kit's sound; null without a kit.
#[cfg(target_arch = "m68k")]
unsafe fn active_sound(track: u32) -> *mut u8 {
    extern "C" {
        static mf_track_state: u8;
        static mf_kit: u8;
    }
    let state = core::hint::black_box(core::ptr::addr_of!(mf_track_state) as usize);
    let kit = core::hint::black_box(core::ptr::addr_of!(mf_kit) as usize);
    if state == 0 || kit == 0 || track >= TRACKS as u32 {
        return core::ptr::null_mut();
    }
    let p = core::ptr::read_volatile((state + ACTIVE_SOUND + 4 * track as usize) as *const usize);
    if p != 0 {
        return p as *mut u8;
    }
    let k = core::ptr::read_volatile(kit as *const usize);
    if k == 0 {
        return core::ptr::null_mut();
    }
    (k + KIT_SOUND_OFF + KIT_SOUND_STRIDE * track as usize) as *mut u8
}
#[cfg(not(target_arch = "m68k"))]
unsafe fn active_sound(_: u32) -> *mut u8 {
    let _ = (KIT_SOUND_OFF, KIT_SOUND_STRIDE, ACTIVE_SOUND);
    core::ptr::null_mut()
}

/// The value in effect of extended row `e` on `track` (the seam of S4, finding 179 "For S4"): a trig lock or a turn of the track (`live`), else the value of the
/// sound that plays (a sound lock's pool sound or the kit's), else the row's default; 0 for a row the track's machine does not have. Callable from any task.
#[no_mangle]
pub unsafe extern "C" fn dks_ext_value(track: u32, e: u32) -> i32 {
    if e as usize >= MAX {
        return 0;
    }
    if let Some(v) = live().held(track, e as usize) {
        return v;
    }
    let sound = active_sound(track);
    if sound.is_null() {
        return 0;
    }
    let ty = sound_type(sound);
    Slab::of_sound(sound).get(ty, table().rows(ty), e as usize)
}
