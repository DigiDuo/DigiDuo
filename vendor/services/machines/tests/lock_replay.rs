// Run the firmware hook against a reused event pool slot, in a separate
// integration test process because the live mirror is global.
#[path = "../dks/src/ext.rs"]
mod hooks;
use dkrt_svc_machines::ext::{
    event::{Event, CAPACITY, COUNT, ENTRIES, ENTRY},
    lanes::{COUNTS, STEPS, TRACKS},
    live::live,
    slab::FIRST,
};

#[test]
fn reused_event_does_not_reapply_an_earlier_steps_locks() {
    let mut lanes = vec![0xff; COUNTS + TRACKS * STEPS];
    let mut bytes = vec![0; ENTRIES + CAPACITY * ENTRY];
    let block = lanes.as_mut_ptr();
    let event = bytes.as_mut_ptr();
    let algo = FIRST + 2;
    unsafe {
        // FM Drum step 3, edited again after collection and before PLAY.
        let trig = Event::at(event).unwrap();
        assert!(trig.append(25, 0x4000));
        assert_eq!(hooks::dks_lock_set(block, 0, 2, algo, 256), 1);
        hooks::dks_lock_collect(0, event, block, 2);
        assert_eq!(hooks::dks_lock_set(block, 0, 2, algo, 1280), 1);
        for _ in 0..2 {
            live().release_locks(0);
            assert_eq!(hooks::dks_lock_apply(0, event), 1);
            assert_eq!(live().held(0, 2), Some(1280));
            assert_eq!(trig.get(0), (25, 0x4000));
        }
        // Step 4 restores, then step 5 reuses the address with no locks.
        // The stock sequencer does not call the collector for an empty step.
        live().release_locks(0);
        bytes[COUNT..COUNT + 4].fill(0);
        assert_eq!(hooks::dks_lock_apply(0, event), 0);
        assert_eq!(live().held(0, 2), None);
    }
}
