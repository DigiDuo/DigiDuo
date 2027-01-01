//! Every hook of the machines service as assembler (ColdFire, GNU syntax): `hooks-common.s` (the page entries, one routine for both devices), `hooks-dt2.s` and `hooks-dn2.s`, in one
//! object (a hook is declared for its device only, `module.toml` `devices` and the `service!` call). The files are plain `.s`, included here only, so that the host tests of core/rows
//! assemble them as they are (`tests/test_pk_machines_fw.py`). They read the table `DKRT_MF_TAB` (`lib.rs`) and call `dks_page_key` and `dks_page_turn` (`fw.rs`).
#[cfg(target_arch = "m68k")]
use core::arch::global_asm;

// The assembler is ColdFire code. A host build (the assembly test of the runtime runs the declarations of `service!`) has an empty function for each entry, so that the entry
// addresses exist.
#[cfg(target_arch = "m68k")]
global_asm!(include_str!("hooks-common.s"));
#[cfg(target_arch = "m68k")]
global_asm!(include_str!("hooks-dt2.s"));
#[cfg(target_arch = "m68k")]
global_asm!(include_str!("hooks-dn2.s"));

macro_rules! entries {
    ($($(#[$m:meta])* $name:ident,)*) => {
        $(
            #[cfg(target_arch = "m68k")]
            extern "C" {
                $(#[$m])*
                pub fn $name();
            }
            #[cfg(not(target_arch = "m68k"))]
            $(#[$m])*
            pub extern "C" fn $name() {}
        )*
    };
}

entries! {
    // both devices: the machine page's draw, code, key and turn (the stock tail is bound per firmware)
    mf_draw_hook,
    mf_code_hook,
    mf_key_hook,
    mf_turn_hook,
    // Digitakt II
    mf_clone5,
    mf_typearg,
    mf_srcpage,
    mf_rank,
    mf_ext_get,
    mf_ext_set,
    mf_ext_tmp,
    mf_ext_multi,
    mf_retype,
    mf_lk_get,
    mf_lk_has,
    mf_lk_set,
    mf_lk_clear,
    mf_lk_collect,
    mf_lk_apply,
    mf_lk_restore,
    mf_lk_unmask,
    mf_lk_save,
    mf_lk_load,
    mf_lk_clrstep,
    mf_lk_clrtrk,
    mf_lk_cptrk,
    mf_lk_cppage,
    mf_lk_rotate,
    mf_lk_recount,
    mf_lk_ppage_a,
    mf_lk_ppage_b,
    mf_lk_ptrk_a,
    mf_lk_ptrk_b,
    mf_control_all,
    mf_ext_code,
    mf_ext_dlist,
    mf_ext_lfo,
    mf_ext_mods,
    mf_ext_block,
    mf_ext_cc,
    mf_ext_nrpn,
    mf_ext_dload,
    mf_ext_dsave,
    mf_ext_mload,
    mf_ext_msave,
    mf_lk_tcopy,
    mf_lk_nmove,
    // Digitone II
    mf_copy,
    mf_group,
    mf_typemap0,
    mf_typemap1,
    mf_typemap2,
    mf_frametype,
    mf_reader,
    mf_owner,
}
