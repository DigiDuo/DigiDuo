"""Build an isolated, temporary DT2 maintenance runtime in the ignored work tree."""

from pathlib import Path
import sys

src = Path(sys.argv[1]) / "runtime/core/src/rs/src"


def change(name, old, new):
    file = src / name
    text = file.read_text()
    assert text.count(old) == (2 if name == "selection.rs" else 1), name
    file.write_text(text.replace(old, new, 1))


# Restore the resident-core defaults in a separate build tree. Maintenance
# has no built-in intro or default machine selection.
for name in ("devices/digitakt-ii.toml", "runtime/core/abi.toml",
             "runtime/core/include/dkrt.h", "runtime/core/sdk/src/gen_abi.rs"):
    path = Path(sys.argv[1]) / name
    text = path.read_text()
    assert text.count("474112") == 1
    path.write_text(text.replace("474112", "520192").replace("315392", "307200"))
boot = (src / "boot.rs").read_text()
start = boot.index("    // Seed an empty selection.")
end = boot.index("    dlog::ev(logk::BOOT_START", start)
change("boot.rs", boot[start:end], "")
change("intro.rs", """    // The built-in release scene ends on its own, even on a fast card.
    if crate::platform::device_name() != 0x64743200 {
        write_volatile(table.add(1), 0);
    }""", "    write_volatile(table.add(1), 0);")

# No package, old module, machine or menu may execute in maintenance mode.
change(
    "boot_env.rs",
    "    unsafe fn load_package(&self) -> PackageStatus {",
    """    unsafe fn load_package(&self) -> PackageStatus {
        return PackageStatus::Missing;""",
)
# Reset both selection records using normal validated writes, dropping the
# old map, counter and stable period as well as all selected paths.
change(
    "selection.rs",
    "let r = sel::next_record(&cur, s.flags, s.count, &s.paths);",
    """let mut r = sel::next_record(&cur, s.flags, s.count, &s.paths);
    if s.count == 0 {
        let seq = r.seq;
        r = Record::empty();
        r.seq = seq;
    }""",
)
# Replace the generic clear command. It cannot drop files, even when the store
# is damaged. Only an explicit request on an empty
# table can schedule the UI task to reset the settings record.
change(
    "store_cmds.rs",
    "    cmd_clear(seq, buf, body, blen)",
    """    if blen != 4 || rd32(body) != 0x53455430 || !card::writable() || sw::is_open() || sw::leased_any() {
        return reply(CMD_CLEAR, seq, E_MSG, 0);
    }
    match state(buf) {
        Ok(t) if t.h.count == 0 => crate::settings::request_empty(),
        _ => return reply(CMD_CLEAR, seq, E_INUSE, 0),
    }
    reply(CMD_CLEAR, seq, OK, 0)""",
)
change(
    "settings.rs",
    "pub unsafe fn tick() {",
    """pub unsafe fn tick() {
    if read_volatile(addr_of!(RESET_PENDING)) != 0 && crate::store_writer::acquire() {
        core::ptr::write_volatile(addr_of_mut!(RESET_PENDING), 0);
        if card::writable() && !is_off() && state().damaged == 0 && state().dirty == 0 {
            set::init(&mut area()[..], state().card_seq);
            if flush() == OK { flush(); }
        }
        crate::store_writer::unlock();
    }""",
)
with (src / "settings.rs").open("a") as f:
    f.write("""
static mut RESET_PENDING: u32 = 0;
pub(crate) unsafe fn request_empty() {
    core::ptr::write_volatile(addr_of_mut!(RESET_PENDING), 1);
}
""")
