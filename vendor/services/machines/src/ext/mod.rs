//! Extended parameter rows (finding 174 option C, stage S1; docs/findings/175-dt2-extended-param-rows.md): parameter rows of a run-time machine whose mirror index lies past
//! the 71 stock indexes (`0x47..0x79`). Their values live in the sound's slice table (`slab`), which the stock code saves, loads and copies with the sound; the firmware's
//! sound getter and setter reach them through two hooks at their index bounds, and the formatter of each row is a thunk into `format`. The rows come from three generic
//! records (`record`); the static `table` holds them for the hooks. P-locks (S2, finding 179): the locks are stock pattern lanes (`lanes`, saved with the storage
//! ids of `id`), a trig's locks travel in its event (`event`) and the values in effect per track are `live`. Modulation and MIDI (S3, finding 182): each row's control
//! word (`ctl`: CC, NRPN, flags), the LFO and mod-source offsets per track and block (`modulation`), the MIDI lookups of the table. The DSP block of a track (S4,
//! finding 184): `dsp`, from each machine's `DSP_MAP` record.
pub mod apply;
pub mod check;
pub mod ctl;
pub mod dsp;
pub mod event;
pub mod format;
pub mod glide;
pub mod id;
pub mod lanes;
pub mod live;
pub mod modulation;
pub mod record;
pub mod slab;
pub mod table;

pub use ctl::Ctl;
pub use format::{Format, List};
pub use slab::Slab;
pub use table::{table, ExtTable, Row};
