//! The `machines` service as a service file (`services/machines.dks`): the crate `dkrt-svc-machines` over the `dkc_*` imports, the hooks of the machine framework (`hooks.rs`),
//! the click flow's firmware calls and the exports `dk_param_get` and `dk_param_set` (`fw.rs`), the native pages over the firmware (`native.rs`), the two builder calls that take a callback (`builder.rs`), the list of all exports (`gen_exports.rs`, written by `patchkit gen`); the image table `machines_info` is bound by `Provider::start_in` of the owner (`info::bind`)
//! (docs/plans/runtime-and-services.md section 13.2, R12-6).
// a host build (the assembly test of the runtime) has std; the file is `no_std` on the ColdFire
#![cfg_attr(target_arch = "m68k", no_std)]
#![cfg_attr(target_arch = "m68k", feature(asm_experimental_arch))]

use dkrt_sdk::records::KINDS_MACHINES;
use dkrt_svc_machines::machines::Machines;

pub mod builder;
pub mod ext;
pub mod fw;
#[rustfmt::skip]
mod gen_exports;
mod guard;
mod hooks;
pub mod native;
pub mod step;

dkrt_svc_rt::service!(
    Machines,
    "machines",
    &KINDS_MACHINES,
    parts = [Records, Dsp, Tick, Describe],
    hooks = [
        ("cf.machine.hook.clone.5", hooks::mf_clone5),
        ("cf.machine.hook.param_code.args", hooks::mf_typearg),
        ("cf.machine.hook.srcpage", hooks::mf_srcpage),
        ("cf.param.hook.sound_get_ext", hooks::mf_ext_get),
        ("cf.param.hook.sound_set_ext", hooks::mf_ext_set),
        ("cf.param.hook.sound_tmp_ext", hooks::mf_ext_tmp),
        ("cf.param.hook.sound_multi_ext", hooks::mf_ext_multi),
        ("cf.machine.hook.set_type", hooks::mf_retype),
        ("cf.seq.hook.lock_get", hooks::mf_lk_get),
        ("cf.seq.hook.lock_has", hooks::mf_lk_has),
        ("cf.seq.hook.lock_set", hooks::mf_lk_set),
        ("cf.seq.hook.lock_clear", hooks::mf_lk_clear),
        ("cf.seq.hook.lock_collect", hooks::mf_lk_collect),
        ("cf.seq.hook.lock_apply", hooks::mf_lk_apply),
        ("cf.seq.hook.lock_restore", hooks::mf_lk_restore),
        ("cf.seq.hook.lock_unmask", hooks::mf_lk_unmask),
        ("cf.seq.hook.lanes_save", hooks::mf_lk_save),
        ("cf.seq.hook.lanes_load", hooks::mf_lk_load),
        ("cf.seq.hook.lock_clear_step", hooks::mf_lk_clrstep),
        ("cf.seq.hook.lock_clear_track", hooks::mf_lk_clrtrk),
        ("cf.seq.hook.lock_copy_track", hooks::mf_lk_cptrk),
        ("cf.seq.hook.lock_copy_page", hooks::mf_lk_cppage),
        ("cf.seq.hook.lock_rotate", hooks::mf_lk_rotate),
        ("cf.seq.hook.lock_recount", hooks::mf_lk_recount),
        ("cf.seq.hook.lock_paste_page_a", hooks::mf_lk_ppage_a),
        ("cf.seq.hook.lock_paste_page_b", hooks::mf_lk_ppage_b),
        ("cf.seq.hook.lock_paste_track_a", hooks::mf_lk_ptrk_a),
        ("cf.seq.hook.lock_paste_track_b", hooks::mf_lk_ptrk_b),
        ("cf.param.hook.control_all", hooks::mf_control_all),
        ("cf.param.hook.index_code_ext", hooks::mf_ext_code),
        ("cf.param.hook.dest_list_ext", hooks::mf_ext_dlist),
        ("cf.lfo.hook.dest_ext", hooks::mf_ext_lfo),
        ("cf.seq.hook.mod_sources_ext", hooks::mf_ext_mods),
        ("cf.seq.hook.lfo_call_ext", hooks::mf_ext_block),
        ("cf.midi.hook.cc_code_ext", hooks::mf_ext_cc),
        ("cf.midi.hook.nrpn_code_ext", hooks::mf_ext_nrpn),
        ("cf.storage.hook.dest_load_ext", hooks::mf_ext_dload),
        ("cf.storage.hook.dest_save_ext", hooks::mf_ext_dsave),
        ("cf.storage.hook.mod_load_ext", hooks::mf_ext_mload),
        ("cf.storage.hook.mod_save_ext", hooks::mf_ext_msave),
        ("cf.seq.hook.trig_copy_ext", hooks::mf_lk_tcopy),
        ("cf.seq.hook.note_move_ext", hooks::mf_lk_nmove),
        ("cf.machine.hook.list_rank_insert", hooks::mf_rank),
        ("cf.machine.hook.group", hooks::mf_group),
        ("cf.machine.hook.type_page.count", hooks::mf_typemap0),
        ("cf.machine.hook.type_page.desc", hooks::mf_typemap1),
        ("cf.machine.hook.param_code.map", hooks::mf_typemap2),
        ("cf.machine.hook.type_reader.load", hooks::mf_reader),
        ("cf.machine.hook.owner_type_load", hooks::mf_owner),
        ("cf.machine.hook.frametype", hooks::mf_frametype),
        ("cf.machine.hook.list.copy_call", hooks::mf_copy),
        ("cf.page.hook.source_draw", hooks::mf_draw_hook),
        ("cf.page.hook.source_code", hooks::mf_code_hook),
        ("cf.page.hook.source_key", hooks::mf_key_hook),
        ("cf.page.hook.source_turn", hooks::mf_turn_hook),
    ],
    fills = [],
    patches = [
        ("cf.machine.hook.patch_list_alloc", 2, Machines::list_bytes),
        (
            "cf.machine.hook.patch_list_vector_end",
            2,
            Machines::list_bytes
        ),
        (
            "cf.machine.hook.patch_list_buffer_end",
            4,
            Machines::list_end
        ),
        ("cf.machine.hook.patch_list_buffer", 4, Machines::list_start),
        ("cf.machine.hook.patch_list_copy", 4, fw::list_copy_target),
    ],
    exports = gen_exports::exports(),
    tick = fw::tick
);
