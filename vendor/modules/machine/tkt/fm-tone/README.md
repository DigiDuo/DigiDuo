# FM TONE

tkt/fm-tone: the Digitone II 1.12 machine FM TONE on the Digitakt II 1.17. The DSP voice is the DN2's own code and tables,
lifted at build time from your own DN2 image by `tools/dsplift` (never in this repository); `src/dsp/fm_tone.s` is the adapter to the
DT2 machine contract. Design, parameter block and proof: [finding 176](../../../../docs/findings/176-dn2-fm-tone-dsp-contract.md).

- `src/rows.c`: the 38 rows of the DN2 machine as the ColdFire declares them (names, ranges, defaults, displays, SYN pages, storage,
  CC/NRPN, block halfword), checked against the findings by `tests/rows.test.ts` ([finding 180](../../../../docs/findings/180-dn2-fm-row-declarations.md)).
- `src/dsp/fm_tone_params.inc`: the per-track parameter block (DN2 frame words) that the DSP reads.
- `tests/rig/`: the voice through the adapter against the DN2 image in place, bit for bit (needs the image).

The comparison at the voice boundary is bit-exact for the rig cases. The
final mix passes through Digitakt filters, gain and envelopes. See the
[local build and verification notes](../FM.md) for the four control pages,
reference captures, runtime dependencies and limits of the audio comparison.

```sh
uv run python -m tools.dsplift.lift fm-tone     # out/dsplift/fm-tone.dko.json from firmware/Digitone_II_OS1.12.syx
pnpm nx:pilot run tkt/fm-tone:test-dsp
pnpm nx:pilot run tkt/fm-tone:test-host
```
