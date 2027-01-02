# Building and maintaining DigiDuo 0.1.4

For the standard USB installation, see the [README](README.md).

## USB installation and troubleshooting

The builder converts the 427 factory sounds locally from the two original firmware files. The USB installer and the ZIP setup page verify the bank digest, check capacity and write only to empty +Drive slots. A retry checks matching names against the complete sound record. The preset library is separate from the sample banks and stays in place on stock restoration.

The installer verifies both sample banks and a temporary setup file on the +Drive before sending the OS. The bootloader stays unchanged. On first startup the Digitakt II installs nine components and removes the temporary file. Chrome checks for all five machines when MIDI reconnects.

If Chrome cannot confirm startup, leave power connected until the main screen appears. Press **FUNC + SRC** to check the machine list.

If setup was interrupted, wait for startup to finish. Open the installer, select both original OS files, click **Merge** and choose **Install via USB** again.

- **Check and repair** verifies the installation without resending the running OS.
- **Update DigiDuo** upgrades recognised earlier builds.

Save and check any backup before approving a replacement. If another sample occupies a required path, back it up and move it before retrying.

## Manual installation

After **Merge**, choose **Download ZIP** and extract the archive. Follow `Components/README.txt`. Load the supplied `.syx` onto the Digitakt II, wait for startup and open `Finish DigiDuo Setup.html` in desktop Chrome to install the +Drive components. Use files from the same ZIP.

## Restore and recovery

**Restore stock OS** uses a temporary maintenance OS to back up and remove recognised digikit packages, selection and settings. The backup excludes projects and samples. Back them up separately.

Unknown files stop cleanup. You can return to stock without cleanup or resume an interrupted restore using your original Digitakt II OS 1.17 file. The installer leaves the sample library intact and does not erase free space.

## Rebuild from source

The repository and the installer’s source download contain the builder and the modified digikit tree under `vendor/`. The release menu in vendor/runtime/apps/digikit-menu
already includes the changes applied by tools/release-menu.mjs.
tools/catalog.json records the SHA-256 digests for both inputs and all
twelve outputs. No stock firmware, extracted instruments or samples are
included in the source. Supply originals you are authorised to use.

For a byte comparison, extract the source and run the following from its
root using Node 24, esbuild 0.28.2 on PATH, Python 3, Rust 1.98.1 and the wasm32-unknown-unknown
target. Set DT_SYX and DN_SYX to the stock file paths and REFERENCE_DIR
to the reference directory produced by tools/firmware.sh below.

```sh
node tools/build.mjs vendor "$DT_SYX" "$DN_SYX" "$REFERENCE_DIR"
```

To build the reference directory from the firmware sources instead, use
the tool versions in vendor/mise.toml. In `vendor/`, follow the developer
setup in `vendor/README.md`, put the stock files in firmware/, build patchkit
with `cargo build -p patchkit --features record-rules --release --target-dir dist/cargo`,
copy dist/cargo/release/patchkit to dist/patchkit/patchkit and follow the asset preparation steps
in modules/machine/tkt/FM.md. Use the committed DSP budgets. From the
source root run the following commands.

```sh
sh tools/firmware.sh
node tools/build.mjs vendor "$DT_SYX" "$DN_SYX" vendor/out/digiduo
```

The firmware script regenerates the startup caption from the DigiDuo About
menu version. Keep it in sync with the first line of `src/guide.txt`. The builder
checks that the compiled OS contains the corresponding animation.

The firmware script uses the DT2 devtest patch set. It makes no device
connection. The builder fixes the release hashes and stops if a component
differs. For modified builds, review the new hashes and update the catalogue
and any changed machine layout ranges in tools/routes.json before packaging.
For each new release or hardware trial, run `node tools/register-image.mjs "$REFERENCE_DIR/DigiDuo.syx"`
after updating the catalogue, then rebuild the page. Registration checks the pinned
firmware, adds the outgoing build to USB updates and extends the compatibility test.
The build checks each supported upgrade path and the ID in the generated page.
The generated website is in docs/. Serve all five files together.

The software licence grants no rights to Elektron firmware or trademarks.
Keep proprietary firmware separate from public source distributions.

## Rebuild the recovery image

To rebuild the maintenance delta, use a disposable copy of the prepared
vendor tree. Run `python3 tools/maintenance.py COPY` from the source root.
In that copy, rebuild core/runtime with `patchkit build core/runtime --force`.
Run `patchkit apply --firmware "$DT_SYX" --modules core/runtime --image-only -o maintenance.syx`
and `patchkit preflight maintenance.syx`. From the source root, run
`node tools/maintenance.mjs "$DT_SYX" COPY/maintenance.syx`. The script
checks both complete images and rejects changes outside MAIN.

## Attribution

This independent project is derived from [digikit](https://github.com/ElekLabs/digikit).
Em D and the digikit contributors developed the runtime, module SDK,
patching tools and emulator on which this work depends.

digikit by Em D - https://github.com/ElekLabs/digikit

Copyright (C) 2026 Em D (digikit). Modified 2026-12-29 for DigiDuo.
Covered software may be modified and redistributed under AGPL-3.0-or-later
with the additional terms in [NOTICE](NOTICE). See [LICENSE](LICENSE).
Provided without warranty. The original third-party notices remain in the
source tree. DigiDuo is an independent project with no claim of endorsement.
