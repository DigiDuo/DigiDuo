| machines.dks on the Digitakt II (1.17): the ColdFire routines the service's hooks run. The dispatch is the image's (`runtime/platform/rows/src/cf/type-dispatch-dt2.s`).
|
| Each hook is entered by a `jmp.l` that the runtime writes at its firmware site (a hook of a service is raw: no trampoline). The routine takes the whole
| control flow of the site and ends in the stock code either by `jmp dk_tail_<hash of the hook>` (the displaced instructions of the site as in the user's firmware, made by
| the port file) or, when a branch is among them, by `jmp mf_x_*` to an exit that the hook declares in `ports/fw` (`exits`; `dk_exit_<hash>_<n>`, an absolute address the port file resolves:
| the jump changes no register or flag). The aliases `mf_x_*`, `mf_spt` are the `[object.externs]` of module.toml.
| `DKRT_MF_TAB` holds the registry words of the image's `rows_info` (core/rows), bound by `start` (`info.rs`); its words give the registry rows and counts and the address of the slot map. Offsets T_* below; the same layout is in hooks-dn2.s and in `image.rs`.
|
| Hook convention: registers the stock site frees are scratch (`ports/fw/machine.toml` lists them per hook); everything else a routine saves.
| The image keeps the dispatch hook (`mf_dispatch` of core/rows: it answers a type of the registry with its row).

    .text
    .balignw 4, 0x4e71

| row layout (bytes), the field order of core/rows' [[registry.field]]
    .equ O_CLONE,  44
    .equ ROWSIZE,  64


| the table (byte offsets of the words of DKRT_MF_TAB; `image.rs` has the same layout)
    .equ T_FIRST, 12
    .equ T_COUNT, 16
    .equ T_ROWS, 24
    .equ T_SLOTMAP, 28

| mfd_row: d0 = index k (< count) -> a0 = &machines.rows[k]. Preserves every other register (not the flags).
mfd_row:
    move.l  %d1,-(%sp)
    move.l  #ROWSIZE,%d1
    muls.l  %d0,%d1
    add.l   DKRT_MF_TAB+T_ROWS,%d1
    movea.l %d1,%a0
    move.l  (%sp)+,%d1
    rts

| clone.5 is the masked test `(type & ~2) == 4` (types 4 and 6): d0 becomes the clone_of of an added type before the stock mask. Site (12 bytes): the test itself,
| `moveq #-3,D1; and.l D1,D0; moveq #4,D1; cmp.l D0,D1; beq.w T`. It continues at T (the table word EQ) when equal, else behind the site.
    .globl mf_clone5
mf_clone5:
    move.l  %a0,-(%sp)
    move.l  %d0,%d1
    sub.l   DKRT_MF_TAB+T_FIRST,%d0
    cmp.l   DKRT_MF_TAB+T_COUNT,%d0
    bcc.s   1f
    bsr.w   mfd_row
    move.l  O_CLONE(%a0),%d1
1:  move.l  %d1,%d0
    movea.l (%sp)+,%a0
    moveq   #-3,%d1                     | the stock test
    and.l   %d1,%d0
    moveq   #4,%d1
    cmp.l   %d0,%d1
    bne.s   2f
    jmp     mf_x_c5_eq
2:  jmp     mf_x_c5_ne

| ---- type argument of the parameter mapping: `FUN(index, type, filter)` answers the parameter code of a (mirror index 25..34, machine type) pair. For an added type:
| the slots with a descriptor field answer with the entry's field, the two without (29, 30: MANUAL SLICE's Sample Bank / Slot rows, which the stock map holds for its
| owner but no descriptor lists) answer as the clone does (the stack argument is replaced by the clone's type, then the stock code runs); every other index runs the
| stock code. Site (8 bytes): `move.l 0x10(sp),D0; movea.l 0x14(sp),A1` in the middle of the function; a0 = index, d1 live; d0, a1 are reloaded, d2 and a2 are saved by
| the function (they are saved here too).
    .globl mf_typearg
mf_typearg:
    move.l  0x10(%sp),%d0
    sub.l   DKRT_MF_TAB+T_FIRST,%d0
    cmp.l   DKRT_MF_TAB+T_COUNT,%d0
    bcc.s   9f
    lea     -16(%sp),%sp
    movem.l %d1-%d2/%a0/%a2,(%sp)
    move.l  %a0,%d2
    subi.l  #25,%d2
    cmpi.l  #9,%d2
    bhi.s   7f
    lsl.l   #2,%d2
    movea.l DKRT_MF_TAB+T_SLOTMAP,%a2
    move.l  (%a2,%d2.l),%d2
    bmi.s   6f
    bsr.w   mfd_row
    move.l  (%a0,%d2.l),%d0
    movem.l (%sp),%d1-%d2/%a0/%a2
    lea     16(%sp),%sp
    jmp     mf_x_typearg                | the second exit of the stock code, with d0 = the field
6:  bsr.w   mfd_row
    move.l  O_CLONE(%a0),%d0
    movem.l (%sp),%d1-%d2/%a0/%a2
    lea     16(%sp),%sp
    move.l  %d0,0x10(%sp)
    bra.s   9f
7:  movem.l (%sp),%d1-%d2/%a0/%a2
    lea     16(%sp),%sp
9:  jmp     dk_tail_09514a38            | the stock instructions of the site, copied by the runtime from the port file, and on

| ---- SRC page count (docs/findings/50, 175). The page list of a `ParameterPageView` is a vector of 4-byte entries at view+0x7c (begin), view+0x80 (end) and view+0x84 (capacity);
| the current page is view+0x90; only the count is read (page dots, page keys). `SourcePageView` has two entries (the knob page and the sample view). An added machine has its
| page count (one, two for callback pages, up to five knob pages): at the start of `SourcePageView::vfunc_4` the vector is set to that many entries (grown once when the capacity is
| short) and the page index is 0 when it is past them, and a stock type gets its two entries back. Site (8 bytes, the first test of the
| function): `tst.l 0x90(A2); beq.w T`; a2 = the view, d2 = the draw context. T (table word SP_ALT) is the knob-page branch; the stock path goes on at site + 8
| (SP_STOCK). SPT is `FUN_4005f6bc` (the type as a signed long, -1 without a track). d0, d1, a0, a1 are free at the site.
    .equ    SRC_PAGES,  1
    .equ    SRC_STOCK,  2           | entries of the stock vector
    .globl mf_srcpage
mf_srcpage:
    move.l  %a2,-(%sp)
    jsr     mf_spt
    addq.l  #4,%sp
    cmp.l   DKRT_MF_TAB+T_FIRST,%d0
    blt.s   1f
    move.l  #SRC_PAGES,-(%sp)
    move.l  %d0,-(%sp)
    jsr     dks_native_page_count
    addq.l  #8,%sp
    move.l  %d0,-(%sp)              | knob pages may be more than the two entries the vector was made with: room for `count` (native.rs; it answers what fits)
    move.l  %a2,-(%sp)
    jsr     dks_native_page_room
    addq.l  #8,%sp
    move.l  %d0,%d1
    lsl.l   #2,%d1
    add.l   0x7c(%a2),%d1
    move.l  %d1,0x80(%a2)
    cmp.l   0x90(%a2),%d0
    bhi.s   4f
    clr.l   0x90(%a2)
4:  jmp     mf_x_sp_alt
1:  move.l  0x80(%a2),%d0           | any other type: the stock vector again if an added type changed its length
    sub.l   0x7c(%a2),%d0
    subq.l  #4 * SRC_STOCK,%d0
    beq.s   2f
    move.l  0x7c(%a2),%d1
    addi.l  #4 * SRC_STOCK,%d1
    move.l  %d1,0x80(%a2)
2:  tst.l   0x90(%a2)
    beq.w   3f
    jmp     mf_x_sp_stock
3:  jmp     mf_x_sp_alt

| ---- rank (the sort comparator's std::map insert): it gets the (type, display position) pairs of DKRT_MF_RANK, which `start` built (src/list.rs), instead of the caller's array.
| Site: the `jsr` of the insert; stack: 0 map, 4 begin, 8 end. d0 free. The pairs are 8 bytes; DKRT_MF_RANKN of them.
    .globl mf_rank
mf_rank:
    move.l  #DKRT_MF_RANK,%d0
    move.l  %d0,4(%sp)
    move.l  DKRT_MF_RANKN,%d0
    lsl.l   #3,%d0
    addi.l  #DKRT_MF_RANK,%d0
    move.l  %d0,8(%sp)
    jmp     mf_x_rank

| ---- extended parameter rows (mirror indexes 0x47..0x79, finding 175): the sound getter and setter refuse an index past 0x46 with `moveq #0x46,D0; cmp.l Dn,D0; blt`; the
| hooks take that refusal and ask the service for the slab of the sound (`dks_ext_get`, `dks_ext_set` of ext.rs: 0 and nothing written for a type or index without a row).
| Getter (SoundParameterSet vfunc_10, site 6 bytes): d0 = the sound, d2 = the index; exit 1 the stock read (site + 6), exit 2 the return with d0 (the restore of d2/a2 and rts).
    .globl mf_ext_get
mf_ext_get:
    moveq   #0x46,%d1
    cmp.l   %d2,%d1
    blt.s   1f
    jmp     mf_x_eg_stock
1:  move.l  %d2,-(%sp)
    move.l  %d0,-(%sp)
    jsr     dks_ext_get
    addq.l  #8,%sp
    jmp     mf_x_eg_ret

| Setter (SoundParameterSet vfunc_31, site 8 bytes): d0 = the sound, d3 = the index, d4 = the value; exit 1 the stock store (site + 8), exit 2 the function's return.
    .globl mf_ext_set
mf_ext_set:
    moveq   #0x46,%d1
    cmp.l   %d3,%d1
    blt.s   1f
    jmp     mf_x_es_stock
1:  move.l  %d4,-(%sp)
    move.l  %d3,-(%sp)
    move.l  %d0,-(%sp)
    jsr     dks_ext_set
    lea     12(%sp),%sp
    bsr.w   mfx_after_set           | what the stock setter does after its store: the live lock record, the value in effect
    jmp     mf_x_es_ret

| The stock setter's work after its store, for an extended row (finding 179). d2 = the code, d3 = the index, d4 = the value, d5 = the track, d7.b = record a live
| lock (vfunc_31's argument 5: the stock path calls the live lock record `FUN_40042af0(project, track, code, value)`, which reaches the lock setter below through
| the code), d6.b = notify only (argument 6: the stock path sends the sound's change instead of writing the mirror). Without d6 the value is in effect on the track
| as the stock mirror write `FUN_4002d7a4` makes it (dks_ext_hold); with d6 the sound's change notice goes out as the stock one does (0x4003bf96: the info
| (type word, index, 1) in the setter's own locals -0xc(a6), then vtable +0x10 of the object at a2 + 0x10; the type word is read from the setter's own
| `move.l #imm,d1` at 0x4003bf9c, 0x34 bytes before its return site; finding 188 M2). Preserves d0, d2-d7/a2-a6.
mfx_after_set:
    tst.b   %d7
    beq.s   1f
    jsr     mf_project
    move.l  %d4,-(%sp)
    move.l  %d2,-(%sp)
    move.l  %d5,-(%sp)
    move.l  %d0,-(%sp)
    jsr     mf_live_rec
    lea     16(%sp),%sp
1:  tst.b   %d6
    bne.s   2f
    move.l  %d4,-(%sp)
    move.l  %d3,-(%sp)
    move.l  %d5,-(%sp)
    jsr     dks_ext_hold
    lea     12(%sp),%sp
    rts
2:  move.l  %d0,-(%sp)
    lea     mf_x_es_ret,%a0
    move.l  -0x34(%a0),-0xc(%a6)
    move.l  %d3,-0x8(%a6)
    move.b  #1,-0x4(%a6)
    movea.l 0x10(%a2),%a0
    movea.l (%a0),%a1
    pea     -0xc(%a6)
    move.l  %a0,-(%sp)
    movea.l 0x10(%a1),%a1
    jsr     (%a1)
    addq.l  #8,%sp
    move.l  (%sp)+,%d0
    rts

| The temporary set (SoundParameterSet vfunc_13, the value in effect without a store in the sound; site 8 bytes, its index bound `moveq #0x46,D0; cmp.l D4,D0;
| blt.w`): d2 = the code, d3 = the value, d4 = the index, d5 = the track, d6.b = record a live lock. An extended index does what the stock path does after the
| bound (the live lock record, the value in effect), then returns (exit 2); a stock index takes the stock path (exit 1). The stock tail's parameter cache update
| (`FUN_400f3888`) is not run for an extended index.
    .globl mf_ext_tmp
mf_ext_tmp:
    moveq   #0x46,%d0
    cmp.l   %d4,%d0
    blt.s   1f
    jmp     mf_x_et_stock
1:  tst.b   %d6
    beq.s   2f
    jsr     mf_project
    move.l  %d3,-(%sp)
    move.l  %d2,-(%sp)
    move.l  %d5,-(%sp)
    move.l  %d0,-(%sp)
    jsr     mf_live_rec
    lea     16(%sp),%sp
2:  move.l  %d3,-(%sp)
    move.l  %d4,-(%sp)
    move.l  %d5,-(%sp)
    jsr     dks_ext_hold
    lea     12(%sp),%sp
    jmp     mf_x_et_ret

| The multi-set (SoundParameterSet vfunc_15: a vector of (code, value) pairs, randomise and the paste of a parameter set; site 10 bytes in its loop:
| `moveq #0x46,D1; move.l D0,-0x14(A6); cmp.l D0,D1; bcc.b store`): d0 = the index of the pair at a3 (the value is the halfword at a3 + 6), a5 = the sound. A stock
| index takes the stock store (exit 2, which lists the index as changed); an extended index is stored in the slab (dks_ext_set) and not listed (the listeners of
| the change read the stock mirror by index), then the loop goes on (exit 1). d1, a0, a1 are free.
    .globl mf_ext_multi
mf_ext_multi:
    move.l  %d0,-0x14(%a6)
    moveq   #0x46,%d1
    cmp.l   %d0,%d1
    bcs.s   1f
    jmp     mf_x_em_store
1:  move.w  6(%a3),%d1
    ext.l   %d1
    move.l  %d1,-(%sp)
    move.l  %d0,-(%sp)
    move.l  %a5,-(%sp)
    jsr     dks_ext_set
    lea     12(%sp),%sp
    jmp     mf_x_em_next

| ---- the machine change (the stock setter `FUN_40051712(object, type, track, flag)`: it stores the type at Sound + 0xa2): after it, a sound whose type changed
| takes the new type's slab (dks_ext_retype: the defaults of a type with extended rows, a cleared slab for any other). At the entry 0(sp) = return, 4(sp) = the
| object (its vtable +0x28 gives the sound); d0, d1, a0, a1 are free.
    .globl mf_retype
mf_retype:
    movea.l 4(%sp),%a0
    movea.l (%a0),%a1
    move.l  %a0,-(%sp)
    movea.l 0x28(%a1),%a1
    jsr     (%a1)
    addq.l  #4,%sp
    tst.l   %d0
    bne.s   1f
    jmp     mf_t_retype                 | no sound: the stock code alone
1:  movea.l %d0,%a0
    moveq   #0,%d1
    move.b  0xa2(%a0),%d1
    move.l  %d1,-(%sp)                  | 4(sp): the old type
    move.l  %d0,-(%sp)                  | 0(sp): the sound
    move.l  24(%sp),-(%sp)              | the four arguments again (12 + 12 on the stack)
    move.l  24(%sp),-(%sp)
    move.l  24(%sp),-(%sp)
    move.l  24(%sp),-(%sp)
    jsr     mf_s_retype
    lea     16(%sp),%sp
    movea.l (%sp)+,%a0                  | the sound
    move.l  (%sp)+,%d1                  | the old type
    move.l  %d0,-(%sp)                  | the stock answer
    moveq   #0,%d0
    move.b  0xa2(%a0),%d0
    cmp.l   %d0,%d1
    beq.s   2f
    move.l  %a0,-(%sp)
    jsr     dks_ext_retype
    addq.l  #4,%sp
2:  move.l  (%sp)+,%d0
    rts

| ---- p-locks of extended rows (finding 179). The lock API of `PatternParamLocks` takes (object, track, step, index[, value]) on the stack; the object's vtable
| +0x28 gives its lane block. Each hook sits on the function's entry (8 bytes, the stock prologue is the tail): an index of an extended row (0x47..0x79) is the
| service's (lanes.rs, a scan of the 80 lanes), any other index the stock code's. d0, d1, a0, a1 are free at an entry (compiled code).

| mfl_block: d0 = the lane block of the object at 8(sp) (its 4(sp) at the hook's entry: this routine is called with bsr). Clobbers d0, d1, a0, a1.
mfl_block:
    movea.l 8(%sp),%a0
    movea.l (%a0),%a1
    move.l  %a0,-(%sp)
    movea.l 0x28(%a1),%a1
    jsr     (%a1)
    addq.l  #4,%sp
    rts

| mfl_ext: carry set when the long at 8(sp) + 12 (the index at 16(sp) of the hook's entry; called with bsr) is an extended row's, clear otherwise. Clobbers d0.
mfl_ext:
    move.l  20(%sp),%d0
    subi.l  #0x47,%d0
    cmpi.l  #0x79 - 0x47 + 1,%d0
    rts

| The lock getter FUN_400405ce: d0 = the value or -1.
    .globl mf_lk_get
mf_lk_get:
    bsr.w   mfl_ext
    bcs.s   1f
    jmp     mf_t_lkget
1:  bsr.w   mfl_block
    move.l  16(%sp),-(%sp)              | index, step, track (16, 12 + 4, 8 + 8)
    move.l  16(%sp),-(%sp)
    move.l  16(%sp),-(%sp)
    move.l  %d0,-(%sp)
    jsr     dks_lock_get
    lea     16(%sp),%sp
    rts

| "Has a lock" FUN_40040424 (the stock code clamps the index to 0x46): d0.b = 1 or 0.
    .globl mf_lk_has
mf_lk_has:
    bsr.w   mfl_ext
    bcs.s   1f
    jmp     mf_t_lkhas
1:  bsr.w   mfl_block
    move.l  16(%sp),-(%sp)
    move.l  16(%sp),-(%sp)
    move.l  16(%sp),-(%sp)
    move.l  %d0,-(%sp)
    jsr     dks_lock_has
    lea     16(%sp),%sp
    rts

| The lock setter PatternParamLocksParamChangedInfo::ctor_dtor 0x40040702 (object, track, step, index, value): d0.b = 1 when the lock is written. The stock setter
| then notifies the object (vtable +0x10) with a change naming (index, track); here the notice is the stock clear's (no info: the pattern's storage copy converts
| every lane, `mf_lk_save`), as an index past 0x46 would be refused by the single-lane converter.
    .globl mf_lk_set
mf_lk_set:
    bsr.w   mfl_ext
    bcs.s   1f
    jmp     mf_t_lkset
1:  bsr.w   mfl_block
    move.l  20(%sp),-(%sp)              | value, index, step, track (20, 16 + 4, 12 + 8, 8 + 12)
    move.l  20(%sp),-(%sp)
    move.l  20(%sp),-(%sp)
    move.l  20(%sp),-(%sp)
    move.l  %d0,-(%sp)
    jsr     dks_lock_set
    lea     20(%sp),%sp
    bra.s   mfl_notify

| The lock clear FUN_40040822 (object, track, step, index; the stock code clamps the index to 0x46): d0.b = 1 when a lock was cleared, then the stock notice.
    .globl mf_lk_clear
mf_lk_clear:
    bsr.w   mfl_ext
    bcs.s   1f
    jmp     mf_t_lkclr
1:  bsr.w   mfl_block
    move.l  16(%sp),-(%sp)
    move.l  16(%sp),-(%sp)
    move.l  16(%sp),-(%sp)
    move.l  %d0,-(%sp)
    jsr     dks_lock_clear
    lea     16(%sp),%sp
| d0 = 1: notify the object at 4(sp) as the stock clear does (`vtable +0x10 (object, 0)`), answer 1; d0 = 0: answer 0.
mfl_notify:
    tst.l   %d0
    beq.s   1f
    movea.l 4(%sp),%a0
    movea.l (%a0),%a1
    clr.l   -(%sp)
    move.l  %a0,-(%sp)
    movea.l 0x10(%a1),%a1
    jsr     (%a1)
    addq.l  #8,%sp
    moveq   #1,%d0
1:  rts

| The lock collector FUN_400d6916(track, event, block, _, step) of a trig: the stock entries, then the extended locks of the step (dks_lock_collect).
    .globl mf_lk_collect
mf_lk_collect:
    move.l  20(%sp),-(%sp)
    move.l  20(%sp),-(%sp)
    move.l  20(%sp),-(%sp)
    move.l  20(%sp),-(%sp)
    move.l  20(%sp),-(%sp)
    jsr     mf_s_lkcol
    lea     20(%sp),%sp
    move.l  20(%sp),-(%sp)              | step, block, event, track (20, 12 + 4, 8 + 8, 4 + 12)
    move.l  16(%sp),-(%sp)
    move.l  16(%sp),-(%sp)
    move.l  16(%sp),-(%sp)
    jsr     dks_lock_collect
    lea     16(%sp),%sp
    rts

| The lock applier FUN_400d9368(track, event, mirror) of vector 191: the extended entries go into effect (dks_lock_apply, which answers the number of stock entries
| and moves them to the front); the stock applier sees only those (it has no index bound), then the count is put back (vector 191 may apply the event twice).
    .globl mf_lk_apply
mf_lk_apply:
    move.l  8(%sp),-(%sp)
    move.l  8(%sp),-(%sp)
    jsr     dks_lock_apply
    addq.l  #8,%sp
    movea.l 8(%sp),%a0
    tst.l   %a0
    bne.s   1f
    jmp     mf_t_lkapp                  | no event: the stock code alone
1:  move.l  8(%a0),-(%sp)               | the count
    move.l  %d0,8(%a0)
    move.l  16(%sp),-(%sp)              | mirror, event, track (12 + 4, 8 + 8, 4 + 12)
    move.l  16(%sp),-(%sp)
    move.l  16(%sp),-(%sp)
    jsr     mf_s_lkapp
    lea     12(%sp),%sp
    movea.l 12(%sp),%a0
    move.l  (%sp)+,8(%a0)
    rts

| The restore FUN_400d9210(track, mirror, sound) and the mask clear FUN_400d9328(track) of a new trig: the stock code, then the track's extended rows take the
| sound's values again (the restore: dks_lock_restore, which also sets their glide on the sound's value as the stock restore does; the mask clear:
| dks_lock_release).
    .globl mf_lk_restore
mf_lk_restore:
    move.l  12(%sp),-(%sp)
    move.l  12(%sp),-(%sp)
    move.l  12(%sp),-(%sp)
    jsr     mf_s_lkres
    lea     12(%sp),%sp
    move.l  12(%sp),-(%sp)              | sound, track (12, 4 + 4)
    move.l  8(%sp),-(%sp)
    jsr     dks_lock_restore
    addq.l  #8,%sp
    rts
    .globl mf_lk_unmask
mf_lk_unmask:
    move.l  4(%sp),-(%sp)
    jsr     mf_s_lkunm
    addq.l  #4,%sp
mfl_release:
    move.l  4(%sp),-(%sp)
    jsr     dks_lock_release
    addq.l  #4,%sp
    rts

| The lanes' storage converter FUN_400dc804(saved, block) (the pattern's saved copy of every lane): the stock copy, then the storage ids of the extended lanes
| (dks_lock_save; the stock table has no entry for them). d0.b is the stock answer.
    .globl mf_lk_save
mf_lk_save:
    move.l  8(%sp),-(%sp)
    move.l  8(%sp),-(%sp)
    jsr     mf_s_lksav
    addq.l  #8,%sp
    tst.b   %d0
    beq.s   1f
    move.l  %d0,-(%sp)
    move.l  12(%sp),-(%sp)
    move.l  12(%sp),-(%sp)
    jsr     dks_lock_save
    addq.l  #8,%sp
    move.l  (%sp)+,%d0
1:  rts

| The lanes' loader FUN_400dc60a(block, saved): the stock load (it skips ids >= 0x4d), then the extended lanes (dks_lock_load). d0.b is the stock answer.
    .globl mf_lk_load
mf_lk_load:
    move.l  8(%sp),-(%sp)
    move.l  8(%sp),-(%sp)
    jsr     mf_s_lkld
    addq.l  #8,%sp
    tst.b   %d0
    beq.s   1f
    move.l  %d0,-(%sp)
    move.l  12(%sp),-(%sp)
    move.l  12(%sp),-(%sp)
    jsr     dks_lock_load
    addq.l  #8,%sp
    move.l  (%sp)+,%d0
1:  rts

| ---- the copy, paste, shift and clear twins (finding 179 §2.1): the stock functions walk the lanes whose byte 1 is the track, which an extended lane (byte 1
| 0x20 | track) never is; each hook runs the stock code, then the same operation on the extended lanes.

| mfl_tblk: a0 = a track object (+0x2c its lock object); d0 = the lock object's lane block (its vtable +0x28), 0 without one. Clobbers d0, d1, a0, a1.
mfl_tblk:
    movea.l 0x2c(%a0),%a0
    move.l  %a0,%d0
    beq.s   1f
    movea.l (%a0),%a1
    move.l  %a0,-(%sp)
    movea.l 0x28(%a1),%a1
    jsr     (%a1)
    addq.l  #4,%sp
1:  rts

| mfl_tnotify: d0 != 0: the lock object of the track object a0 is notified as the stock clear does (`vtable +0x10 (object, 0)`). Clobbers d0, d1, a0, a1.
mfl_tnotify:
    tst.l   %d0
    beq.s   1f
    movea.l 0x2c(%a0),%a0
    movea.l (%a0),%a1
    clr.l   -(%sp)
    move.l  %a0,-(%sp)
    movea.l 0x10(%a1),%a1
    jsr     (%a1)
    addq.l  #8,%sp
1:  rts

| The clear of a step's locks FUN_40040962(locks, track, step): the stock clear, then the step's extended locks (dks_lock_clear_step), the notice when one went.
    .globl mf_lk_clrstep
mf_lk_clrstep:
    move.l  12(%sp),-(%sp)
    move.l  12(%sp),-(%sp)
    move.l  12(%sp),-(%sp)
    jsr     mf_s_lkcs
    lea     12(%sp),%sp
    bsr.w   mfl_block
    move.l  12(%sp),-(%sp)              | step, track (12, 8 + 4)
    move.l  12(%sp),-(%sp)
    move.l  %d0,-(%sp)
    jsr     dks_lock_clear_step
    lea     12(%sp),%sp
    bra.w   mfl_notify

| The recount of a step's locks FUN_40040650(locks, track, step): the stock count (lanes whose byte 1 is the track), then the count with the extended lanes
| (dks_lock_recount); the sequencer collects a step only when its count is not 0.
    .globl mf_lk_recount
mf_lk_recount:
    move.l  12(%sp),-(%sp)
    move.l  12(%sp),-(%sp)
    move.l  12(%sp),-(%sp)
    jsr     mf_s_lkrc
    lea     12(%sp),%sp
    bsr.w   mfl_block
    move.l  12(%sp),-(%sp)              | step, track (12, 8 + 4)
    move.l  12(%sp),-(%sp)
    move.l  %d0,-(%sp)
    jsr     dks_lock_recount
    lea     12(%sp),%sp
    rts

| The track clear FUN_400e5af8(track, track data, block, _): the stock clear, then the track's extended lanes of the block (dks_lock_clear_track).
    .globl mf_lk_clrtrk
mf_lk_clrtrk:
    move.l  16(%sp),-(%sp)
    move.l  16(%sp),-(%sp)
    move.l  16(%sp),-(%sp)
    move.l  16(%sp),-(%sp)
    jsr     mf_s_lkct
    lea     16(%sp),%sp
    move.l  4(%sp),-(%sp)               | track
    move.l  16(%sp),-(%sp)              | block (12 + 4)
    jsr     dks_lock_clear_track
    addq.l  #8,%sp
    rts

| The track copy FUN_40040d68(pair, src track, dst track): the stock copy, then the extended lanes (dks_lock_copy_track(*pair, **(pair + 4), src, dst)).
    .globl mf_lk_cptrk
mf_lk_cptrk:
    move.l  12(%sp),-(%sp)
    move.l  12(%sp),-(%sp)
    move.l  12(%sp),-(%sp)
    jsr     mf_s_lkcpt
    lea     12(%sp),%sp
    movea.l 4(%sp),%a0
    move.l  12(%sp),-(%sp)              | dst track
    move.l  12(%sp),-(%sp)              | src track (8 + 4)
    movea.l 4(%a0),%a1
    move.l  (%a1),-(%sp)                | dst block
    move.l  (%a0),-(%sp)                | src block
    jsr     dks_lock_copy_track
    lea     16(%sp),%sp
    rts

| The page copy FUN_400559a6(track object, from, to): the stock copy, then the track's extended locks (dks_lock_copy_page), the notice when one changed.
    .globl mf_lk_cppage
mf_lk_cppage:
    move.l  12(%sp),-(%sp)
    move.l  12(%sp),-(%sp)
    move.l  12(%sp),-(%sp)
    jsr     mf_s_lkcpp
    lea     12(%sp),%sp
    move.l  12(%sp),-(%sp)              | to
    move.l  12(%sp),-(%sp)              | from (8 + 4)
    movea.l 12(%sp),%a0                 | the object (4 + 8)
    move.l  0x3c(%a0),-(%sp)            | track
    bsr.w   mfl_tblk
    move.l  %d0,-(%sp)
    jsr     dks_lock_copy_page
    lea     16(%sp),%sp
    movea.l 4(%sp),%a0
    bra.w   mfl_tnotify

| The shift FUN_40055bd6(track object, dir, len): the stock shift; when it answered 1, the track's extended locks the same way (dks_lock_rotate; len < 0 is the
| track length, cf.seq.fn.track_length), the notice when one moved. d0 is the stock answer.
    .globl mf_lk_rotate
mf_lk_rotate:
    move.l  12(%sp),-(%sp)
    move.l  12(%sp),-(%sp)
    move.l  12(%sp),-(%sp)
    jsr     mf_s_lkrot
    lea     12(%sp),%sp
    tst.b   %d0
    beq.s   9f
    move.l  %d0,-(%sp)                  | +4: the stock answer
    move.l  16(%sp),%d0                 | len (12 + 4)
    bge.s   1f
    move.l  8(%sp),-(%sp)               | the object (4 + 4)
    jsr     mf_tlen
    addq.l  #4,%sp
1:  move.l  %d0,-(%sp)                  | +8: len
    move.l  16(%sp),-(%sp)              | +12: dir (8 + 8)
    movea.l 16(%sp),%a0                 | the object (4 + 12)
    move.l  0x3c(%a0),-(%sp)            | +16: track
    bsr.w   mfl_tblk
    move.l  %d0,-(%sp)
    jsr     dks_lock_rotate
    lea     16(%sp),%sp
    movea.l 8(%sp),%a0                  | the object (4 + 4)
    bsr.w   mfl_tnotify
    move.l  (%sp)+,%d0
9:  rts

| The pastes from the clipboard, after their lane loop (raw sites, 6 bytes `movea.l (0x30,A2),A0` and `suba.l A3,A3` or `clr.l D2`): a2 the track object,
| (-0x10,A6) the clipboard buffer; a page paste has the block in a3, the first target step in d3 and the first source step in d4 (16 steps), a track paste the
| block in d2 (128 steps from 0). dks_lock_paste(block, clip, track, from, to, n); then the replaced instructions; d0, d1, a0, a1 are dead there.
    .macro  mf_ppage exit
    moveq   #16,%d0
    move.l  %d0,-(%sp)
    move.l  %d3,-(%sp)
    move.l  %d4,-(%sp)
    move.l  0x3c(%a2),-(%sp)
    move.l  -0x10(%a6),-(%sp)
    move.l  %a3,-(%sp)
    jsr     dks_lock_paste
    lea     24(%sp),%sp
    movea.l 0x30(%a2),%a0
    suba.l  %a3,%a3
    jmp     \exit
    .endm
    .macro  mf_ptrack exit
    move.l  #128,-(%sp)
    clr.l   -(%sp)
    clr.l   -(%sp)
    move.l  0x3c(%a2),-(%sp)
    move.l  -0x10(%a6),-(%sp)
    move.l  %d2,-(%sp)
    jsr     dks_lock_paste
    lea     24(%sp),%sp
    movea.l 0x30(%a2),%a0
    clr.l   %d2
    jmp     \exit
    .endm
    .globl mf_lk_ppage_a, mf_lk_ppage_b, mf_lk_ptrk_a, mf_lk_ptrk_b
mf_lk_ppage_a:
    mf_ppage mf_x_ppa
mf_lk_ppage_b:
    mf_ppage mf_x_ppb
mf_lk_ptrk_a:
    mf_ptrack mf_x_pta
mf_lk_ptrk_b:
    mf_ptrack mf_x_ptb

| The trig copy (TrigsCopy 0x4005889a) and the step move (0x4005a470) collect a step's locks by index 0..0x46 through the lock API (raw, 6 bytes at each loop's bound
| `moveq #0x47,D0; cmp.l Dn,D0; bne.b loop`, Dn d6 or d7 the next index): the loop goes on over the extended indexes (the lock hooks above answer them), so the
| copied or moved step keeps its extended locks (finding 182); after 0x79 behind the loop with d0 = 0x47.
    .macro  mf_lkloop reg, loop, done
    cmpi.l  #0x79 + 1,\reg
    bcs.s   1f
    moveq   #0x47,%d0
    jmp     \done
1:  jmp     \loop
    .endm
    .globl mf_lk_tcopy, mf_lk_nmove
mf_lk_tcopy:
    mf_lkloop %d6, mf_x_tc_loop, mf_x_tc_end
mf_lk_nmove:
    mf_lkloop %d7, mf_x_nm_loop, mf_x_nm_end

| Control All shares its mapper with non-SRC pages. Check the view's
| encoder mapper before reading its page. A zero code skips this track.
    .globl mf_control_all
mf_control_all:
    movea.l 4(%sp),%a0
    movea.l (%a0),%a1
    move.l  0xbc(%a1),%d0
    cmpi.l  #mf_source_code,%d0
    bne.s   1f
    move.l  16(%sp),-(%sp)
    move.l  12(%sp),-(%sp)
    move.l  %a0,-(%sp)
    jsr     dks_control_all
    lea     12(%sp),%sp
    tst.l   %d0
    bmi.s   1f
    rts
1:  jmp     mf_t_control_all

| ---- modulation and MIDI of the extended rows (finding 182).

| The index-to-code map FUN_400da3a2(index, type, filter) (entry, 6 bytes; the stock code answers 0 past 0x46): an extended index answers the code of the type's row
| (dks_ext_code, 0 without one); unused synth source words answer 0, other indexes use the stock code. d0, d1, a0, a1 are free at the entry.
    .globl mf_ext_code
mf_ext_code:
    move.l  4(%sp),%d0
    cmpi.l  #25,%d0
    bcs.s   3f
    cmpi.l  #30,%d0
    bhi.s   2f
    move.l  8(%sp),-(%sp)
    move.l  %d0,-(%sp)
    jsr     dks_stock_destination
    addq.l  #8,%sp
    tst.l   %d0
    bne.s   3f
    rts
2:  subi.l  #0x47,%d0
    cmpi.l  #0x79 - 0x47 + 1,%d0
    bcs.s   1f
3:  jmp     mf_t_code
1:  move.l  8(%sp),-(%sp)               | type, index (8, 4 + 4)
    move.l  8(%sp),-(%sp)
    jsr     dks_ext_code
    addq.l  #8,%sp
    rts

| The DEST list builder (0x4003d9a2: for index 0 to 0x46 the set's vtable +0x50 gives a code, kept when its LFO mask passes) at its loop bound (raw, 6 bytes
| `moveq #0x47,D1; cmp.l D2,D1; bne.b loop`; d2 the next index, a5 the set): for a sound parameter set (vtable +0x50 = SoundParameterSet::vfunc_20, which reaches the
| map above) the loop goes on over the extended indexes 0x47..0x79, so the rows whose mask passes join the list; exit 1 the loop, exit 2 behind it with d1 = 0x47 as
| the stock code leaves it.
    .globl mf_ext_dlist
mf_ext_dlist:
    cmpi.l  #0x47,%d2
    bcs.s   9f
    bne.s   1f
    movea.l (%a5),%a0
    move.l  0x50(%a0),%d1
    cmpi.l  #mf_sound_icode,%d1
    bne.s   8f
1:  cmpi.l  #0x79 + 1,%d2
    bcs.s   9f
8:  moveq   #0x47,%d1
    jmp     mf_x_dl_end
9:  jmp     mf_x_dl_loop

| The LFO pass FUN_4013961e at its destination bound (raw, 6 bytes `move.l D2,D1; cmp.l D2,D7; bcs.b skip`; d2 the destination index, d7 0x46, d0 the scaled LFO
| value, a3 the LFO's block words (+8 the depth), frame (0x38,SP) the track, (0x3c,SP) the LFO 2..0): every LFO records its destination, the depth word and the LFO
| value (dks_ext_lfo; an extended destination keeps the contribution the stock code would add, computed there); then the stock path: exit 1 the stock apply
| (d1 = d2), exit 2 the skip. d0 and d2 are kept; d1, a0, a1 are free.
    .globl mf_ext_lfo
mf_ext_lfo:
    move.l  %d0,-(%sp)
    move.l  %d2,-(%sp)
    move.w  8(%a3),%d1                  | the depth word
    ext.l   %d1
    move.l  %d1,-(%sp)
    move.l  8(%sp),-(%sp)               | the LFO value (d0)
    move.l  8(%sp),-(%sp)               | x (d2)
    move.l  0x3c + 20(%sp),-(%sp)       | the LFO (five words pushed)
    move.l  0x38 + 24(%sp),-(%sp)       | the track
    jsr     dks_ext_lfo
    lea     20(%sp),%sp
    move.l  (%sp)+,%d2
    move.l  (%sp)+,%d0
    moveq   #0x46,%d7
    move.l  %d2,%d1
    cmp.l   %d2,%d7
    bcs.s   3f
    jmp     mf_x_lfo_stock
3:  jmp     mf_x_lfo_skip

| The call of the mod sources FUN_400d9508(block) in vector 191 (0x4002e90c, 6 bytes `jsr (abs).l`; the block is on the stack): first the extended destinations
| leave this block's copy of the mod config (dks_ext_mods), then the call (the tail). d0, d1, a0, a1 are free.
    .globl mf_ext_mods
mf_ext_mods:
    move.l  (%sp),-(%sp)
    jsr     dks_ext_mods
    addq.l  #4,%sp
    jmp     mf_t_mods

| The call of the LFO pass FUN_4013961e(block, tempo, d6) in vector 191 (0x4002e91c, 6 bytes `jsr (abs).l`; the three arguments are on the stack): the call itself,
| then the DSP blocks of the tracks (dks_ext_block(block, tempo), finding 184), then the end of the site. d0, d1, a0, a1 are free after the call.
    .globl mf_ext_block
mf_ext_block:
    jsr     mf_lfo_pass
    move.l  4(%sp),-(%sp)               | the tempo
    move.l  4(%sp),-(%sp)               | the block
    jsr     dks_ext_block
    addq.l  #8,%sp
    jmp     mf_x_block

| The MIDI lookups FUN_400dab9e(track, type, filter, cc) and FUN_400dac80(track, type, filter, nrpn) (entries, 8 bytes): a number one of the type's extended rows or shown
| parameter words declares answers its code (dks_ext_midi); else the stock lookup (which has no map for a type past 6).
    .macro  mf_midi kind, tail
    move.l  16(%sp),-(%sp)              | number, type, track (16, 8 + 4, 4 + 8)
    move.l  12(%sp),-(%sp)
    move.l  12(%sp),-(%sp)
    pea     \kind
    jsr     dks_ext_midi
    lea     16(%sp),%sp
    tst.l   %d0
    beq.s   1f
    rts
1:  jmp     \tail
    .endm
    .globl mf_ext_cc, mf_ext_nrpn
mf_ext_cc:
    mf_midi 0, mf_t_cc
mf_ext_nrpn:
    mf_midi 1, mf_t_nrpn

| The LFO destinations of a sound in its saved form (the stock sound loader 0x400db3b2 and saver 0x400dba94 convert the three DEST bytes with the id tables, which
| end at index 0x44 and id 0x4c): an extended row's index is saved as its storage id and loaded back (dks_ext_dest_out, dks_ext_dest_in), any other byte through the
| stock table (a0). Loader (raw, 6 bytes at 0x400db450, behind the stock `mvs.b` of the first byte and core/rows' patched `moveq` into d2, which stays): a2 the
| sound, the words at +0x1c, +0x2c, +0x3c, each converted from its byte. Saver (raw, 8 bytes at 0x400dbb12): a2 the saved sound, the words at +0x36, +0x38, +0x3a.
| d1, d2, a0, a1 are kept.
    .macro  mf_dest off, fn
    move.b  \off(%a2),%d0
    extb.l  %d0
    move.l  %d0,-(%sp)
    jsr     \fn
    addq.l  #4,%sp
    tst.l   %d0
    bne.s   1f
    move.b  \off(%a2),%d0
    extb.l  %d0
    movea.l 4(%sp),%a0                  | the stock table (saved a0)
    move.l  (%a0,%d0.l*4),%d0
1:  lsl.l   #8,%d0
    move.w  %d0,\off(%a2)
    .endm
    .globl mf_ext_dload, mf_ext_dsave
mf_ext_dload:
    lea     -12(%sp),%sp
    movem.l %d1/%a0-%a1,(%sp)
    mf_dest 0x1c, dks_ext_dest_in
    mf_dest 0x2c, dks_ext_dest_in
    mf_dest 0x3c, dks_ext_dest_in
    movem.l (%sp),%d1/%a0-%a1
    lea     12(%sp),%sp
    jmp     mf_x_dload
mf_ext_dsave:
    lea     -12(%sp),%sp
    movem.l %d1/%a0-%a1,(%sp)
    mf_dest 0x36, dks_ext_dest_out
    mf_dest 0x38, dks_ext_dest_out
    mf_dest 0x3a, dks_ext_dest_out
    movem.l (%sp),%d1/%a0-%a1
    lea     12(%sp),%sp
    jmp     mf_x_dsave

| The mod-source entry converters of the sound loader and saver, FUN_400db2f6(dst, src) and FUN_400db328(dst, src) (entries, 8 bytes): an entry whose destination is
| an extended row is converted here (dks_ext_mod_load, dks_ext_mod_save answer 1), any other by the stock code. d0.b = 1 as the stock answer.
    .macro  mf_mconv fn, tail
    move.l  8(%sp),-(%sp)
    move.l  8(%sp),-(%sp)
    jsr     \fn
    addq.l  #8,%sp
    tst.l   %d0
    beq.s   1f
    rts
1:  jmp     \tail
    .endm
    .globl mf_ext_mload, mf_ext_msave
mf_ext_mload:
    mf_mconv dks_ext_mod_load, mf_t_mload
mf_ext_msave:
    mf_mconv dks_ext_mod_save, mf_t_msave

| Fast path for the modulation pass. The six sources each hold four
| big-endian depth/destination pairs. Any non-stock destination must go
| through the full pass, including malformed destinations above 0x7fff.
    .globl mf_mods_are_stock
mf_mods_are_stock:
    move.l  4(%sp),%a0
    moveq   #0,%d0
    moveq   #0x46,%d1
    .irp    off,2,6,10,14,18,22,26,30,34,38,42,46,50,54,58,62,66,70,74,78,82,86,90,94
    move.w  \off(%a0),%d0
    cmp.l   %d1,%d0
    bhi.w   1f
    .endr
    moveq   #1,%d0
    rts
1:
    moveq   #0,%d0
    rts

| Compare pairs of halfwords in two snapshots. Both inputs can start at a
| two-byte boundary. Read exactly the requested pairs, including on mismatch
| at the end of a track. The caller compares any odd halfword separately.
    .globl mf_block_equal
mf_block_equal:
    move.l  4(%sp),%a0
    move.l  8(%sp),%a1
    move.l  12(%sp),%d1
    beq.s   2f
1:
    move.l  (%a0)+,%d0
    cmp.l   (%a1)+,%d0
    bne.s   3f
    subq.l  #1,%d1
    bne.s   1b
2:
    moveq   #1,%d0
    rts
3:
    moveq   #0,%d0
    rts

| Each two-byte BSR returns just past its row. Branch out of opposite ends
| to keep both spans in short range and the row stride constant. The NOP
| keeps the last BSR displacement nonzero. Discard the extra return address
| before forwarding fmt(value, buf) to dks_ext_format(k, value, buf).
    .globl mf_fmt_thunks
.Lfmt_back:
    bra.w   mf_fmt_common
mf_fmt_thunks:
.Lfmt_first:
    .rept   52
    bsr.s   .Lfmt_back
    .endr
    .rept   53
    bsr.s   mf_fmt_common
    .endr
    nop
mf_fmt_common:
    move.l  (%sp)+,%d0
    lea     .Lfmt_first+2(%pc),%a0
    sub.l   %a0,%d0
    lsr.l   #1,%d0
    move.l  8(%sp),-(%sp)               | buf
    move.l  8(%sp),-(%sp)               | value
    move.l  %d0,-(%sp)
    jsr     dks_ext_format
    lea     12(%sp),%sp
    rts
