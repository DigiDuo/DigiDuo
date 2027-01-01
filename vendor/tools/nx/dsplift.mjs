// The `lift` target of a module whose DSP object merges a lift of stock DSP code (`merge = ["out/dsplift/NAME.dko.json"]` in an
// [[object]] of module.toml; tools/dsplift, docs/findings/176-dn2-fm-tone-dsp-contract.md). It runs the lifter with `--skip-missing`:
// without the user's stock image it writes nothing, and the targets that need the object skip the module (the rig suites) or name the
// command (`pack`). The lifted object is vendor-derived build output: the target is never cached (no copy of it enters an Nx cache).
// Every target of the module that builds or runs the DSP object depends on it; `test-dsp` also keys on tools/dsplift, whose
// voice reference (voice_ref.py) the module's rig test runs.

const LIFTED = /^out\/dsplift\/([a-z0-9-]+)\.dko\.json$/;

/** The manifest names of the lifts a module.toml merges. */
export const liftNames = (manifest) =>
  [...new Set((manifest.object ?? []).flatMap((o) => o.merge ?? []))].flatMap((p) => {
    const m = LIFTED.exec(p);
    return m ? [m[1]] : [];
  });

const NEEDS_LIFT = ['pack', 'test-dsp', 'test-dsp-conformance', 'test-conformance-all'];

/** `targets` with the `lift` target and the dependencies on it, for a module that merges lifts. */
export function withLift(manifest, targets) {
  const names = liftNames(manifest);
  if (!names.length) return targets;
  const out = { ...targets };
  out.lift = {
    executor: 'nx:run-commands',
    cache: false,
    inputs: ['{workspaceRoot}/tools/dsplift/**/*', { runtime: 'node tools/nx/stock-section-hash.mjs' }],
    outputs: names.map((n) => `{workspaceRoot}/out/dsplift/${n}.dko.json`),
    options: {
      command: names.map((n) => `uv run python -m tools.dsplift.lift ${n} --skip-missing`).join(' && '),
      cwd: '.',
    },
  };
  for (const t of NEEDS_LIFT)
    if (out[t])
      out[t] = {
        ...out[t],
        dependsOn: [...(out[t].dependsOn ?? []), 'lift'],
        ...(t === 'test-dsp' && out[t].inputs
          ? { inputs: [...out[t].inputs, '{workspaceRoot}/tools/dsplift/**/*'] }
          : {}),
      };
  return out;
}
