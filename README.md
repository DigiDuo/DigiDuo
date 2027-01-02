# DigiDuo 0.1.5

DigiDuo adds four Digitone II synth machines to the Digitakt II.

[Open the firmware builder](https://digiduo.github.io/DigiDuo/)

## What’s new in 0.1.5

- Press **FUNC + KEYBOARD** once to open the new Keyboard Setup. Turn **E** to choose a chord mode.
- Play chords with one trig, with or without the arp. Press **FUNC + YES** in Keyboard Setup to learn up to 16 chords per pattern.
- Fixed missed keyboard taps and track changes after releasing **TRK + KEYBOARD** together.
- In Keyboard Setup, press **↑/↓** to shift an octave. Holding **KEYBOARD** is optional.
- Hold **TRK + KEYBOARD** to edit the arp. Its Settings entry has been removed.

Already on 0.1.5? Run the updated builder again to get these fixes.

## Quick start

**Keyboard Setup** — Press **FUNC + KEYBOARD** once. Turn **E** for Normal, Folded, Chord Root, Center, Spread or Memory. **F** sets the root, **G** the scale, **H** the chord type or shape and **D** the bass octave. Hold **FUNC** and turn **E**, **F** or **G** to choose per-track or per-pattern settings. Press **NO** to exit.

- In keyboard mode, use **KB + YES** to toggle chords. With a scale selected, trigs 1–8 choose shapes and the bottom row plays one octave. Chromatic mode uses the piano layout.
- In Keyboard Setup, press **FUNC + YES** to learn. Play notes, then use **FUNC + YES** to preview or **FUNC + NO** to clear. Press **YES**, select a trig and press **YES** again to save.
- In Memory mode all 16 trigs recall chords. Slots are stored on this device by project slot, name and pattern. Unsaved projects share a separate bank per pattern. Renaming a project or using Save As selects a different bank.

**Arpeggiator** — Tap **TRK + KEYBOARD** to toggle the arp. Hold the same combination to edit it without changing playback. Press **NO** to close or press a page key such as **SRC** to go there directly.

- Play notes with the trigs. Hold **TRK** and press a trig to change tracks. Exit grid recording before playing notes in the editor.
- A–D adjust mode, speed, octave range and note length.
- Left and right select a step. E sets its pitch offset. Down mutes it and up restores it. H sets the pattern length.
- Hold FUNC and press RECORD, STOP or PLAY to copy, paste or clear the arp.

**Digitone II presets** — Setup installs 427 sounds in free +Drive slots, starting in G and H. Press **PRESET/KIT → PRESET LOAD**. Hold **FUNC + YES** to preview and press **YES** to load the sound and its synth. Two unsupported LFO routes are disabled. Sounds can differ.

## What’s included

- **FM Tone, FM Drum, Wavetone and Swarmer** from the Digitone II
- **XFade** for loop crossfades and better time stretch
- **16 voices** shared across tracks
- **Direct Jump** and **Tune Snap**

## Install via USB

**Experimental firmware for Digitakt II only.** Installation can damage your device or erase data. Back up your projects and samples first.

For a first install, start with stock Digitakt II OS 1.17. To update DigiDuo, follow the same steps below. You can update directly from 0.1.0 through 0.1.4.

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
