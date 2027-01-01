"""Compile the user's Digitone II OLED captures into local, indexed widget data.

Run the FM_WIDGETS proof with FM_AXES, FM_DIGITS and FM_FOCUS separately. Like the DSP
lift, output is local to out/. One base per page holds its static artwork.
Each independent control owns a dictionary of changed vertical bit patterns.
Envelopes, the filter and numeric fields are composed by the module itself.
"""

from functools import lru_cache
from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parents[2]
SOURCE = ROOT / "out/fm-widgets"
DEST = ROOT / "out/dsplift"


@lru_cache(maxsize=32)
def page(machine, number, axis=False):
    frames = []
    for i in range(128):
        name = f"{machine}{number}-{'axis' if axis else ''}{i}.png"
        with Image.open(SOURCE / name) as screen:
            pixels = np.asarray(screen.convert("L"))
            assert pixels.shape == (256, 512), name
            frames.append(pixels[::4, ::4] > 127)
    return np.stack(frames)


def array(ctype, name, values):
    data = [str(int(v)) for v in np.asarray(values).flat]
    lines = [", ".join(data[i : i + 16]) for i in range(0, len(data), 16)]
    return f"static const {ctype} {name}[] = {{\n" + ",\n".join(lines) + "\n};\n"


def words(bits):
    return np.sum(
        bits.astype(np.uint32)
        << np.arange(bits.shape[1], dtype=np.uint32)[None, :, None],
        axis=1,
        dtype=np.uint32,
    )


def compile_page(machine, p):
    bank = page(machine, p)
    fixed = bank[0].copy()
    arrays, calls = [], []
    tone = machine == "tone"

    def sprite(name, src, x, end, y, bottom, key):
        # Within one of the two 32-bit vertical bands of the OLED.
        assert y // 32 == (bottom - 1) // 32
        xor = src[:, y:bottom, x:end] ^ fixed[y:bottom, x:end]
        live = np.flatnonzero(xor.any(axis=(0, 1)))
        left, right = int(live.min()), int(live.max()) + 1
        frames = words(xor[:, :, left:right]) << (y % 32)
        unique, indexes = np.unique(frames, axis=0, return_inverse=True)
        palette, codes = np.unique(unique, return_inverse=True)
        assert len(unique) <= 256 and len(palette) <= 256, name
        arrays.append(array("uint32_t", name + "_bits", palette))
        arrays.append(array("uint8_t", name + "_cols", codes))
        arrays.append(array("uint8_t", name + "_map", indexes))
        calls.append(
            f"tile(c, {x + left}, {int(y < 32)}, {right - left}, {name}_bits, {name}_cols, {name}_map[{key}]);"
        )

    def control(knob, fine=False, copy=None, maximum=127):
        x = [45, 65, 85, 105, 124] if tone else [17, 47, 73, 99, 124]
        left, right = x[knob % 4 : knob % 4 + 2]
        y = 11 if knob < 4 else 39
        src = bank[: maximum + 1]
        key = f"limit(v[{knob}] >> 8, {maximum})"
        if fine:
            src = np.stack([bank, page(machine, p, True)], axis=1).reshape(-1, 64, 128)
            key = f"v[{knob}] >> 7"
        name = f"p{p}k{knob}"
        sprite(name, src, left, right, y, y + 20, key)
        if copy:
            dx, dy, other = copy
            line = calls[-1]
            pos = int(line.split(",")[1])
            if dy:
                # Reuse the palette from the upper row, shifting its bits down
                # one knob row (27 pixels) into the other band.
                line = line.replace("tile(c, ", "lower(c, ")
            calls.append(
                line.replace(f"c, {pos}, ", f"c, {pos + dx}, ").replace(
                    f"v[{knob}]", f"v[{other}]"
                )
            )

    if tone:
        if p == 0:
            algo = bank[:8]
            sprite("routing_top", algo, 17, 45, 11, 32, "algo")
            sprite("routing_bottom", algo, 17, 45, 32, 64, "algo")
            control(0, maximum=7)
            control(1, maximum=18)
            control(2, maximum=35)
            sprite("ratio_b1", bank[:38:2], 106, 123, 17, 22, "pair % 19")
            sprite(
                "ratio_b2", page(machine, p, True)[:19], 106, 123, 23, 28, "pair / 19"
            )
            for k in range(4, 8):
                control(k, True)
        elif p == 1:
            control(3, copy=(0, 27, 7))
        elif p == 2:
            control(0, copy=(0, 27, 4))
            control(1, copy=(0, 27, 5), maximum=1)
            control(2, copy=(0, 27, 6), maximum=1)
            control(3, maximum=4)
        else:
            for x in (54, 74, 94, 114):
                fixed[19:24, x - 8 : x + 9] = False
            for x in (74, 94, 114):
                fixed[49:54, x - 6 : x + 7] = False
    elif p == 0:
        for k in range(4):
            control(k, k in (1, 2, 3))
        control(4, True, copy=(26, 0, 5))
        control(6, True)
        control(7, True)
    elif p == 1:
        for y in (20, 47):
            fixed[y : y + 5, 24:43] = False
        control(3, True, copy=(0, 27, 7))
    elif p == 2:
        for k in range(4):
            control(k, True)
        control(6, maximum=1)
        control(7, maximum=1)
    else:
        for k in (2, 3, 6):
            control(k, True)
        control(7, True)
        # Noise hold/decay reuse the two body controls, with distinct captions.
        for k in (0, 1):
            a, b = (17, 47) if k == 0 else (47, 73)
            assert np.array_equal(bank[:, 11:31, a:b], page(machine, 2)[:, 11:31, a:b])
        fixed[41:56, 22:71] = False
        calls.append("body(c, v);")
    if p == 1:
        for offset in (0, 27):
            fixed[
                13 + offset : 31 + offset, 45 if tone else 46 : 105 if tone else 99
            ] = False
    if tone and p:
        fixed[11:, 17:45] = page(machine, 0)[0, 11:, 17:45]
    columns = words(fixed[None, :32, 17:124])
    cols = np.stack((words(fixed[None, 32:, 17:124]), columns), axis=2)
    arrays.append(array("uint32_t", f"background{p}", cols))
    return arrays, calls


def screen(stem):
    with Image.open(SOURCE / (stem + ".png")) as image:
        return np.asarray(image.convert("L"))[::4, ::4] > 127


def highlights():
    """Assign a bit per operator. Only its position depends on the algorithm."""
    positions = []
    selectors = []
    for algo in range(8):
        base = page("tone", 0)[algo]

        # Phase reset selects all four operators. Each inverted box is
        # seven pixels tall and either five or seven pixels wide.
        def delta(p, k, algo=algo, base=base):
            frame = screen(f"tone{p}-edit{algo}-{k}")
            return (base ^ frame)[11:, 17:45]

        boxes = []
        all_ops = delta(2, 3)
        while all_ops.any():
            y, x = (int(i[0]) for i in np.where(all_ops))
            width = int(np.argmax(~np.r_[all_ops[y, x:], False]))
            assert width in (5, 7) and all_ops[y : y + 7, x : x + width].all()
            boxes.append((x, y, width))
            positions.append((x + 17, y + 11, width))
            all_ops[y : y + 7, x : x + width] = False
        assert len(boxes) == 4
        for p in range(4):
            for k in range(8):
                mask = 0
                if (p, k) not in [(2, 7), (3, 4)]:
                    active = delta(p, k)
                    for i, (x, y, width) in enumerate(boxes):
                        box = active[y : y + 7, x : x + width]
                        if box.all():
                            mask |= 1 << i
                            box[:] = False
                    assert not active.any(), (algo, p, k)
                selectors.append(mask)
    return [
        array("uint8_t", "op_positions", positions),
        array("uint8_t", "op_masks", selectors),
    ]


def generate(machine):
    # Digits in the 3x5 face are read from the single-digit key tracking field.
    digits = page("tone", 3)[:10, 49:54, 73:76]
    assert len(np.unique(digits, axis=0)) == 10
    output = [array("uint8_t", "digits", words(digits))]
    if machine == "tone":
        output.extend(highlights())
    else:
        wide = np.stack([screen(f"digit{i}")[59:64, 83:87] for i in range(10)])
        assert len(np.unique(wide, axis=0)) == 10
        output.append(array("uint8_t", "wide", words(wide)))
    routines = []
    for p in range(4):
        data, calls = compile_page(machine, p)
        output.extend(data)
        if machine == "tone" and not p:
            routines.append(
                "static void routing(uint32_t *c, unsigned algo) {\n"
                + "\n".join(calls[:2])
                + "\n}"
            )
            calls = calls[2:]
        if machine == "drum" and p == 2:
            routines.append(
                "static void body(uint32_t *c, const uint16_t *v) {\n"
                + "\n".join(calls[:2])
                + "\n}"
            )
            calls = ["body(c, v);", *calls[2:]]
        routines.append(
            f"static void panel{p}(uint32_t *c, const uint16_t *v) {{ (void)v;"
        )
        if machine == "tone" and not p:
            routines.append("unsigned pair = limit(v[3],720) >> 1;")
        routines.extend([f"background(c, background{p});", *calls, "}"])
    DEST.mkdir(parents=True, exist_ok=True)
    (DEST / f"fm-{machine}.inc").write_text("\n".join(output + routines) + "\n")


def reference_pixels():
    """Emit page pixels expected by the coupled DT2 test in display order."""
    # Expected operator highlight for a live feedback turn on algorithm 1.
    (SOURCE / "feedback.bits").write_bytes(
        screen("tone0-edit0-6")[11:, 17:45].tobytes()
    )
    for machine in ("tone", "drum"):
        for state in ("min", "max", "mid", "def"):
            for p in range(4):
                name = f"{machine}{p}-{state}"
                pixels = screen(f"{machine}{p}-all-{state}")
                (SOURCE / f"{name}.bits").write_bytes(pixels[11:64, 17:124].tobytes())


if __name__ == "__main__":
    for kind in ("tone", "drum"):
        generate(kind)
    reference_pixels()
