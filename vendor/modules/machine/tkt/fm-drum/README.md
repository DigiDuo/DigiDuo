# FM DRUM

tkt/fm-drum: the Digitone II 1.12 machine FM DRUM on the Digitakt II 1.17. The DSP voice is the DN2's own code and tables,
lifted at build time from your own DN2 image by `tools/dsplift` (never in this repository); `src/dsp/fm_drum.s` is the adapter to the
DT2 machine contract. Design, parameter block and proof: [finding 178](../../../../docs/findings/178-dn2-fm-drum-dsp-contract.md).

- `src/rows.c`: the 30 rows of the DN2 machine as the ColdFire declares them (names, ranges, defaults, displays, SYN pages, storage,
  CC/NRPN, block halfword), checked against the findings by `tests/rows.test.ts` ([finding 180](../../../../docs/findings/180-dn2-fm-row-declarations.md)).
- `src/dsp/fm_drum_params.inc`: the per-track parameter block (DN2 frame words) that the DSP reads.
- `tests/voice.rig.test.ts`: the voice through the adapter against the DN2 image in place, bit for bit (needs the image).
- The 32 transients (331,200 bytes) are a mono 48 kHz sample the lift writes beside the object, `out/dsplift/fm-drum.transients.wav`.
  Put it on the Digitakt II as `TKT/FM-DRUM-TRANSIENTS` (the sample path the module loads into pool entry 0); without it the
  transients are silent and the rest of the voice plays.

The comparison at the voice boundary is bit-exact for the rig cases. The
final mix passes through Digitakt filters, gain and envelopes. See the
[local build and verification notes](../FM.md) for the four control pages,
reference captures, runtime dependencies and limits of the audio comparison.

```sh
uv run python -m tools.dsplift.lift fm-drum     # out/dsplift/fm-drum.dko.json and the transients from firmware/Digitone_II_OS1.12.syx
pnpm nx:pilot run tkt/fm-drum:test-dsp
pnpm nx:pilot run tkt/fm-drum:test-host
```
