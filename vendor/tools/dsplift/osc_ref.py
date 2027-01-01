"""Run the original DN2 1.12 oscillator entry points at their stock addresses."""

import dataclasses
import json
import struct
import sys

from . import drum_ref as dr
from . import manifest as mf
from . import source
from . import voice_ref as vr
from .osc_panel import SOURCE


def reference(machine, cases):
    wave = machine == "wavetone"
    manifest = mf.load(mf.path_of(machine))
    reader = source.open_image(manifest)
    fragment = 0x1C3219 if wave else 0x1C34F0
    p = 0x255554 if wave else 0x255644
    count = 28 if wave else 10
    state = 0x20091000
    # The runner's symbols exist only in this single-machine CLI process.
    dr.FUNCS.update({k[4:]: addr for k, addr in manifest.entries.items()})
    dr.FUNCS["frag"] = fragment
    unpack = dr.Core(reader)
    for k in range(10):
        unpack.poke(vr.ARGS + 4 * k, 0)
    unpack.half(vr.FRAME + 2 * 0x4A, 1 if wave else 3)
    unpack.s.runner.breakpoints = frozenset({vr.RET, fragment})
    unpack.call("unpack", {"R4": 0x268438, "R8": vr.ARGS, "R12": state})
    start = unpack.s.runner.state
    assert start.pc_sw == fragment
    unpack.s.runner.breakpoints = frozenset({vr.RET, dr.BACK})
    voice = dr.Core(reader)
    bank = (SOURCE / "shapes.raw").read_bytes()
    for k, (word,) in enumerate(struct.iter_unpack("<I", bank)):
        voice.poke(0x2001E888 + 4 * k, word)
    for k in range(400):
        voice.poke(state + 4 * k, 0)
    for k in range(32):
        voice.poke(p + 4 * k, 0)
    voice.call("init", {"R4": state, "R8": p})
    for k in range(count):
        unpack.poke(p + 4 * k, voice.peek(p + 4 * k))
    params, outputs = [], []
    for pitch, row in zip(cases["notes"], cases["scenarios"], strict=True):
        for k, x in enumerate(row):
            unpack.half(vr.FRAME + 2 * (0x6D + k), x)
        unpack.s.runner.state = dataclasses.replace(
            start, overlay=unpack.s.runner.state.overlay
        )
        unpack.s.call("_frag", {}, max_steps=10000)
        assert unpack.s.runner.state.pc_sw == dr.BACK
        params.append([unpack.peek(p + 4 * k) for k in range(count)])
        for k, x in enumerate(params[-1]):
            voice.poke(p + 4 * k, x)
        for b in range(6):
            note = struct.unpack("<I", struct.pack("<f", pitch))[0]
            voice.poke(state + 4 * (0xBF if wave else 0x154), note)
            voice.call("setup", {"R4": state, "R8": p})
            if not b:
                if wave:
                    voice.call("reset", {"R4": state, "R8": note})
                voice.call("trigger", {"R4": state, "R8": p})
            voice.call("engine", {"R4": state, "R8": p, "R12": dr.OUT})
            outputs.append([vr.gain(voice.peek(dr.OUT + 4 * i)) for i in range(32)])
    return dict(outputs=outputs, params=params)


if __name__ == "__main__":
    json.dump(reference(sys.argv[1], json.load(sys.stdin)), sys.stdout)
