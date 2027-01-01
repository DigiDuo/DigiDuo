"""The source image of a lift: the user's own stock firmware, found in firmware/ and checked against the manifest's SHA-256.

A missing image is not an error of the build: `ImageMissing` says what to put where, and a caller that builds optional lifted
modules skips them (as a device test without firmware is skipped). A different image is an error.
"""

from __future__ import annotations

import hashlib
from pathlib import Path

from tools.dsplift.manifest import Manifest
from tools.firmware import config
from tools.sharc_dev.sharcldr import SW_ALIAS_BASE, LoadedMemory

L2_BASE = 0x2000_0000  # L2 (0x2000_0000..) and DDR (0x8000_0000..) data are loaded at their own byte address


class ImageMissing(Exception):
    pass


class ImageMismatch(Exception):
    pass


def image_path(m: Manifest, explicit: Path | None = None) -> Path:
    return explicit if explicit is not None else config.stock(m.image_file)


def check(m: Manifest, syx: Path) -> bytes:
    """The bytes of `syx`, after the presence and hash checks."""
    if not syx.is_file():
        raise ImageMissing(
            f"{m.name}: the stock image {syx} is absent; put your own {m.image_file} (sha256 {m.image_sha256}) in firmware/ "
            "(firmware/README.md). Lifted modules are skipped without it."
        )
    blob = syx.read_bytes()
    got = hashlib.sha256(blob).hexdigest()
    if got != m.image_sha256:
        raise ImageMismatch(
            f"{m.name}: {syx} has sha256 {got}, the manifest needs {m.image_sha256}"
        )
    return blob


class Reader:
    """Loaded bytes of the DSP boot stream: `pm(pc, parcels)` code in boot-stream order, `dm(address, n)` data bytes."""

    def __init__(self, memory: LoadedMemory) -> None:
        self.memory = memory

    @staticmethod
    def _got(b: bytes | None, address: int, n: int) -> bytes:
        if b is None:
            raise ValueError(f"{address:#x}+{n}: not loaded by the image")
        return b

    def pm(self, pc: int, parcels: int) -> bytes:
        # read_sw also finds L2 code that the stream writes through the L2 byte window
        return self._got(self.memory.read_sw(pc, 2 * parcels), pc, parcels)

    def dm(self, address: int, n: int) -> bytes:
        """L1 data (below `L2_BASE`) through the short-word alias the loader writes it at; L2 and DDR data at their plain byte address."""
        at = address if address >= L2_BASE else SW_ALIAS_BASE + address
        return self._got(self.memory.read(at, n), address, n)


def open_image(m: Manifest, explicit: Path | None = None) -> Reader:
    from tools.patchkit import dsp_patch

    syx = image_path(m, explicit)
    check(m, syx)
    return Reader(LoadedMemory.from_stream(dsp_patch.section_blob(syx, 7)))
