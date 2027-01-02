# DigiDuo 0.1.4

DigiDuo adds four Digitone II synth machines to the Digitakt II.

[Open the firmware builder](https://digiduo.github.io/DigiDuo/)

## What’s new in 0.1.4

- Added an arpeggiator to all audio machines, including XFade. Switching from OneShot to Wavetone keeps the arp running.
- Added 427 Digitone II presets to the Digitakt II preset browser. Setup uses free slots and skips identical sounds.
- Moved DSP diagnostics out of the Overbridge audio stream. This eliminated the static source in the emulator.

**Use USB MIDI mode for now.** Overbridge recording in Ableton and the reported safe-mode fault remain unverified on hardware.

## Quick start

**Arpeggiator** — Tap **TRK + KEYBOARD** to toggle the arp. Hold the same combination to edit it without changing playback. Press **NO** to close or press a page key such as **SRC** to go there directly.

- Play notes with the trigs. Hold **TRK** and press a trig to change tracks. Exit grid recording before playing notes in the editor.
- A–D adjust mode, speed, octave range and note length.
- Left and right select a step. E sets its pitch offset. Down mutes it and up restores it. H sets the pattern length.
- Hold FUNC and press RECORD, STOP or PLAY to copy, paste or clear the arp.

The four synths store arp settings with compatible DigiDuo presets. Stock audio machines and XFade use settings per track, shared across projects.

**Digitone II presets** — Setup installs 427 sounds in free +Drive slots, starting in G and H. Press **PRESET/KIT → PRESET LOAD**. Hold **FUNC + YES** to preview and press **YES** to load the sound and its synth. Two unsupported LFO routes are disabled. Sounds can differ.

Keep the preset browser closed during setup. If interrupted, run setup again. Existing sounds are preserved, including when you restore stock OS. The synth presets require DigiDuo.

## What’s included

- **FM Tone, FM Drum, Wavetone and Swarmer** from the Digitone II
- **XFade** for loop crossfades and better time stretch
- **16 voices** shared across tracks
- **Direct Jump** and **Tune Snap**

## Install via USB

**Experimental firmware for Digitakt II only.** Installation can damage your device or erase data. Back up your projects and samples first.

For a first install, start with stock Digitakt II OS 1.17. To update DigiDuo, follow the same steps below. You can update directly from 0.1.0 through 0.1.3.

1. Open the [firmware builder](https://digiduo.github.io/DigiDuo/) in desktop Chrome.
2. Select your original **Digitakt II OS 1.17** and **Digitone II OS 1.12** files. Click **Merge**. Both files stay in your browser.
3. Connect your Digitakt II in USB MIDI mode. Close other MIDI apps and click **Install via USB**. Allow MIDI access and press **YES** on the Digitakt II if prompted.

**Installation continues after the first restart.** Preparation can take a few minutes. Keep power and USB connected until DigiDuo is ready.

Select a track and press **FUNC + SRC** to choose a machine.

## Restore stock firmware

Choose **Restore stock OS** in the installer and select your original Digitakt II OS 1.17 file. Save the backup when prompted. Your samples, including the two DigiDuo banks, stay on the +Drive.

See [BUILD.md](BUILD.md) for manual installation, troubleshooting and building from source.

## Credits and licence

DigiDuo is an independent project derived from [digikit](https://github.com/ElekLabs/digikit). It is not affiliated with or endorsed by Elektron.

digikit by Em D - https://github.com/ElekLabs/digikit

[AGPL-3.0-or-later](LICENSE) with additional terms in [NOTICE](NOTICE). Provided without warranty. No liability is accepted for loss or damage.
