"""core/dsp-voice and machine contract 1.2 (stereo machines) on the concrete SHARC+ core, Digitakt II.

A stereo machine returns DK_STEREO and writes R through `out_r`, the odd voice's block of the pair. The even voice leaves a per-track
flag, the odd voice keeps R instead of copying L, and the guard checks and zeroes both blocks. A mono 1.1 machine is unchanged: the odd
voice copies the even voice's block. Skips when Selache is not built."""

import dataclasses

import numpy as np
import pytest
from support.machine_rig import MachineRig, nw
from support.paths import REPO_ROOT

from tools.patchkit import pk_conform, pk_toolchains

pytestmark = pytest.mark.skipif(
    pk_toolchains.selache_dir() is None,
    reason="selache not built (tools/patchkit/pk_toolchains.py selache)",
)

FIXTURE = REPO_ROOT / "tests/fixtures/dsp/stereo-machine.s"


def stereo_rig():
    """The fixture machine on the manifest of test/sine (one parameter: word 0 selects R)."""
    spec = pk_conform.spec("test/sine", "dt2")
    spec = dataclasses.replace(
        spec,
        sources=(str(FIXTURE),),
        entry="_sm_render",
        note_on="_sm_note_on",
        desc="_sm_desc",
    )
    return MachineRig("test/sine", "dt2", spec=spec)


def flag(rig):
    return rig.sess.peek(nw(rig.built.data["_dv_st"]) + rig.track) or 0


def run(rig, select=0):
    rig.set_params({"level": select * 256})
    rig.set_note(60, 100)
    rig.trigger()
    even = rig.block("friendly")
    mid = flag(rig)
    odd = rig.odd_block()
    return even, odd, mid


def test_a_stereo_machine_writes_r_into_the_odd_voice_and_the_odd_voice_keeps_it():
    rig = stereo_rig()
    even, odd, mid = run(rig)
    assert even.returned and even.faults == 0
    assert set(even.samples) == {0.25}
    assert set(even.right) == {0.5}  # R went to the odd buffer during the even voice
    assert set(odd) == {0.5}, "the odd voice did not copy L over R"
    assert mid != 0 and flag(rig) == 0, "set by the even voice, consumed by the odd one"
    # the next block: same again, the flag does not stick
    even, odd, _ = run(rig)
    assert set(even.samples) == {0.25} and set(odd) == {0.5}


@pytest.mark.parametrize("select", [1, 2], ids=["over-bound", "nan"])
def test_the_guard_checks_r_and_zeroes_both_blocks(select):
    rig = stereo_rig()
    even, odd, _ = run(rig, select)
    assert even.faults == 1
    assert set(even.samples) == {0.0}
    assert set(odd) == {0.0}, "R is zeroed and the odd voice copies the silent L"
    assert flag(rig) == 0
    assert rig.read_rec_word(rig.voice, 0x1B8) & 0xFF == 0, "the voice ends"


def test_a_mono_machine_is_unchanged_the_odd_voice_copies_l():
    rig = MachineRig("test/sine", "dt2")
    rig.set_params({"level": 0x7F00})
    rig.set_note(60, 100)
    rig.trigger()
    rig.block("friendly")
    rig.block("friendly")
    even = rig.block("friendly")
    assert all(np.isnan(x) for x in even.right), (
        "a mono machine leaves the odd buffer alone"
    )
    assert flag(rig) == 0
    odd = rig.odd_block()
    assert odd == even.samples and np.max(np.abs(odd)) > 0.1


def test_the_status_bit_is_not_confused_with_the_voice_end():
    """DK_OK | DK_STEREO continues the voice."""
    rig = stereo_rig()
    run(rig)
    assert rig.read_rec_word(rig.voice, 0x1B8) & 0xFF != 0, "DK_OK | DK_STEREO: running"


def test_a_flag_left_by_an_even_voice_whose_odd_voice_did_not_run_does_not_leak():
    """The engine runs the odd voice after the even one; a rig that skips it must not see the guard scan a stale odd buffer."""
    rig = stereo_rig()
    rig.set_params({"level": 0})
    rig.set_note(60, 100)
    rig.trigger()
    rig.block("friendly")
    assert flag(rig) != 0
    again = rig.block("friendly")  # no odd block in between
    assert again.faults == 0 and set(again.samples) == {0.25}


# DT2 1.17 stock pan stage: the pair gate is word +0xd8 of the even voice's param record (byte 0x2506ec + 0xdc * 2t + 0xd8).
def gate_word(rig):
    return rig.sess.peek(nw(0x2506EC + 0xDC * 2 * rig.track + 0xD8)) or 0


def live_gates(rig):
    """The pan loop reads this table before copying the next frame's gates."""
    return [rig.sess.peek(nw(0x24F16C + 8 * t)) or 0 for t in range(16)]


def test_stereo_retrigger_recovers_only_a_missing_left_level_on_block_zero():
    rig = stereo_rig()
    for t in (0, 7, 15):
        rig.select(t)
        left = nw(0x2506EC + rig.voice * 0xDC + 0xCC)
        right = left + nw(0xDC)
        # Distinct pan sentinels would expose an accidental record copy.
        rig.sess.poke(left + 1, 0x3E800000)
        rig.sess.poke(right + 1, 0x3F400000)
        for a, b in ((0, 0), (0, 0x3F540000), (0x3F200000, 0x3F540000)):
            rig.sess.poke(left, a)
            rig.sess.poke(right, b)
            even, _, _ = run(rig)
            assert even.returned and not even.faults
            assert rig.sess.peek(left) == (a or b)
            assert rig.sess.peek(right) == b
            assert rig.sess.peek(left + 1) == 0x3E800000
            assert rig.sess.peek(right + 1) == 0x3F400000
        rig.sess.poke(left, 0)
        assert rig.block().returned
        assert rig.sess.peek(left) == 0, "no gain edits during sustain"


def test_stereo_first_and_last_blocks_address_only_the_rendered_pair():
    rig = stereo_rig()
    for t in range(16):
        rig.select(t)
        for i in range(16):
            rig.sess.poke(nw(0x24F16C + 8 * i), 0)
            rig.sess.poke(nw(0x24F170 + 8 * i), 0x100 + i)
        expected = [int(i == t) for i in range(16)]
        even, odd, _ = run(rig)
        assert even.returned and not even.faults and set(odd) == {0.5}
        assert live_gates(rig) == expected
        assert gate_word(rig) == 1

        # A sustained note refreshes the next gate only. A sentinel
        # distinguishes that path from priming the live table again.
        rig.sess.poke(nw(0x24F16C + 8 * t), 0)
        assert rig.block().returned
        rig.odd_block()
        assert live_gates(rig) == [0] * 16
        assert gate_word(rig) == 1

        # The final block must stay stereo through the mix. The next
        # block sees an idle pair. Repeat as a one-block sound on reuse.
        rig.sess.poke(nw(0x24F16C + 8 * t), 1)
        rig.set_param("level", 3 << 8)
        final = rig.block()
        assert final.returned and not final.faults
        assert set(final.samples) == {0.25} and set(rig.odd_block()) == {0.5}
        assert live_gates(rig) == expected and gate_word(rig) == 0
        assert rig.read_rec_word(rig.voice, 0x1B8) & 0xFF == 0
        rig.sess.poke(nw(0x24F16C + 8 * t), 0)
        run(rig, 3)
        assert live_gates(rig) == expected and gate_word(rig) == 0
        for i in range(16):
            assert rig.sess.peek(nw(0x24F170 + 8 * i)) == 0x100 + i


def test_a_stereo_machine_sets_the_stock_pair_gate_a_mono_machine_leaves_it():
    rig = stereo_rig()
    assert gate_word(rig) == 0
    run(rig)
    assert gate_word(rig) == 1, "stereo pair path of the stock pan stage"
    rig.sess.poke(nw(0x2506EC + 0xDC * 2 * rig.track + 0xD8), 0)
    run(rig)
    assert gate_word(rig) == 1, "every block, a stale 0 cannot stay"

    mono = MachineRig("test/sine", "dt2")
    mono.set_params({"level": 0x7F00})
    mono.set_note(60, 100)
    mono.sess.poke(nw(0x2506EC + 0xCC), 0)
    mono.sess.poke(nw(0x2506EC + 0xDC + 0xCC), 0x3F000000)
    mono.trigger()
    mono.block("friendly")
    mono.block("friendly")
    assert gate_word(mono) == 0
    assert live_gates(mono) == [0] * 16
    assert mono.sess.peek(nw(0x2506EC + 0xCC)) == 0
