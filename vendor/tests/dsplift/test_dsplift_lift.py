"""tools/dsplift: manifest checks, the image checks and the lift into a `.dko.json` object, on synthetic bytes (no firmware)."""

import hashlib

import pytest

from tools.dsplift import lift as lf
from tools.dsplift import manifest as mf
from tools.dsplift import source


def abs24(v: int) -> bytes:
    """A 48-bit instruction in boot-stream order whose 24-bit address field holds v."""
    return bytes([0x04, 0x18, v >> 16 & 0xFF, 0x00]) + (v & 0xFFFF).to_bytes(
        2, "little"
    )


def abs32(v: int) -> bytes:
    return (
        bytes([0x1C, 0x0F])
        + (v >> 16).to_bytes(2, "little")
        + (v & 0xFFFF).to_bytes(2, "little")
    )


class Fake:
    """A reader over synthetic code (pc -> parcels) and data (byte address -> bytes)."""

    def __init__(self, code: dict[int, bytes], data: dict[int, bytes]) -> None:
        self.code, self.data = code, data

    def pm(self, pc: int, parcels: int) -> bytes:
        base = max(a for a in self.code if a <= pc)
        return self.code[base][2 * (pc - base) : 2 * (pc - base + parcels)]

    def dm(self, a: int, n: int) -> bytes:
        base = max(x for x in self.data if x <= a)
        return self.data[base][a - base : a - base + n]


DOC = {
    "name": "t",
    "image": {"file": "x.syx", "sha256": "00" * 32},
    "text": [
        {"name": "a", "start": "0x1000", "end": "0x1009"},
        {"name": "b", "start": "0x2000", "end": "0x2004"},
    ],
    "data": [
        {"name": "d", "start": "0x30000", "end": "0x30010"},
        {"name": "e", "start": "0x30044", "end": "0x30048"},
    ],
    "entries": {"go": "0x1000", "leaf": "0x2002"},
    "tables": [{"at": "0x30004", "words": 1}],
    "abs24": ["0x1000"],
    "abs32": ["0x1003", "0x2000"],
    "rel24": ["0x1006"],
}

# range a: CALL leaf (abs24), I4 = d + 8 (abs32), CALL b (pc-relative, into the other range); range b: push the return pc 0x1003, one parcel
CODE = {
    0x1000: abs24(0x2002) + abs32(0x30008) + abs24(0x2000 - 0x1006),
    0x2000: abs32(0x1003) + b"\x01\x00",
}
DATA = {
    0x30000: b"\x00\x00\x80\x3f" + (0x2002).to_bytes(4, "little") + bytes(8),
    0x30044: b"\xaa" * 4,
}


def test_the_lift_keeps_each_range_whole_and_turns_every_listed_address_into_a_relocation():
    doc = lf.lift(mf.parse(DOC), Fake(CODE, DATA))
    text, data = doc["sections"]
    assert (text["name"], text["kind"], text["size"]) == (
        "lift.text",
        "text",
        28,
    )  # 13 parcels and one pad parcel
    assert (data["name"], data["kind"], data["align"]) == ("lift.data", "data", 64)
    # range e keeps its address modulo 64: 0x30044 % 64 = 4, so it starts at 68 behind the 16 bytes of d
    assert data["size"] == 72 and bytes.fromhex(data["hex"])[68:] == b"\xaa" * 4
    relocs = {
        (r["section"], r["offset"], r["type"], r["symbol"], r["addend"])
        for r in doc["relocs"]
    }
    assert relocs == {
        (
            "lift.text",
            0,
            "sharc.abs24",
            "lift.text",
            9 + 2,
        ),  # leaf: parcel 2 of range b, which starts at parcel 9
        ("lift.text", 3, "sharc.abs32", "lift.data", 8),
        ("lift.text", 9, "sharc.abs32", "lift.text", 3),
        ("lift.data", 4, "sharc.data32", "lift.text", 11),
    }
    # the pc-relative call now spans the new distance: from parcel 6 to parcel 9
    t = bytes.fromhex(text["hex"])
    assert lf.field24(t[12:18]) == 3
    syms = {s["name"]: (s["section"], s["value"], s["global"]) for s in doc["symbols"]}
    assert syms["_go"] == ("lift.text", 0, True) and syms["_leaf"] == (
        "lift.text",
        11,
        True,
    )
    assert syms["_e"] == ("lift.data", 68, True)
    assert lf.layout(mf.parse(DOC)) == ({"a": 0, "b": 9}, {"d": 0, "e": 68})


def test_shared_table_words_get_one_relocation():
    doc = dict(
        DOC, tables=[{"at": "0x30004", "words": 1}, {"at": "0x30004", "words": 1}]
    )
    assert (
        sum(
            r["type"] == "sharc.data32"
            for r in lf.lift(mf.parse(doc), Fake(CODE, DATA))["relocs"]
        )
        == 1
    )


@pytest.mark.parametrize(
    "change",
    [
        {
            "abs24": ["0x1003"],
            "abs32": ["0x2000"],
        },  # the 24-bit field there reads 0x30008: not a lifted pc
        {
            "abs32": ["0x1003", "0x2000", "0x1006"],
            "rel24": [],
        },  # a relative offset read as an address names nothing lifted
        {"tables": [{"at": "0x30000", "words": 1}]},  # a float, not a pc
    ],
)
def test_a_site_whose_field_names_nothing_lifted_is_an_error(change):
    with pytest.raises(lf.LiftError):
        lf.lift(mf.parse(dict(DOC, **change)), Fake(CODE, DATA))


@pytest.mark.parametrize(
    "change",
    [
        {
            "text": [
                {"name": "a", "start": "0x1000", "end": "0x1009"},
                {"name": "b", "start": "0x1008", "end": "0x1010"},
            ]
        },
        {"entries": {"go": "0x3000"}},
        {
            "abs24": ["0x1007"]
        },  # a 48-bit instruction cannot start two parcels before the end
        {"abs24": ["0x1000"], "abs32": ["0x1000"]},
        {"tables": [{"at": "0x3000e", "words": 1}]},
    ],
)
def test_a_manifest_that_does_not_hold_together_is_refused(change):
    with pytest.raises(mf.ManifestError):
        mf.parse(dict(DOC, **change))


def test_the_committed_manifests_parse():
    for p in mf.MANIFESTS.glob("*.json"):
        assert mf.load(p).abs24, p


def test_an_absent_image_says_what_to_put_where_and_a_different_one_is_refused(
    tmp_path,
):
    m = mf.parse(DOC)
    with pytest.raises(source.ImageMissing, match="x.syx"):
        source.check(m, tmp_path / "x.syx")
    (tmp_path / "x.syx").write_bytes(b"not the image")
    with pytest.raises(source.ImageMismatch):
        source.check(m, tmp_path / "x.syx")
    good = mf.parse(
        dict(
            DOC,
            image={
                "file": "x.syx",
                "sha256": hashlib.sha256(b"not the image").hexdigest(),
            },
        )
    )
    assert source.check(good, tmp_path / "x.syx") == b"not the image"


def test_the_command_skips_a_missing_image_only_when_asked(tmp_path, capsys):
    missing = [
        "fm-tone",
        "--syx",
        str(tmp_path / "none.syx"),
        "-o",
        str(tmp_path / "o.json"),
    ]
    assert lf.main(missing) == 2
    assert lf.main([*missing, "--skip-missing"]) == 0
    assert "skip:" in capsys.readouterr().err and not (tmp_path / "o.json").exists()


# a pointer table into lifted data, and an external blob of 8 bytes at 0x80000000 with a 2-entry directory (stride 8) in range d
EXT_DATA = {
    0x30000: (0x30044).to_bytes(4, "little")
    + (0x2002).to_bytes(4, "little")
    + (0x80000000).to_bytes(4, "little")
    + (0x80000004).to_bytes(4, "little"),
    0x30044: b"\xaa" * 4,
    0x80000000: bytes(range(8)),
}
EXT_DOC = dict(
    DOC,
    tables=[{"at": "0x30004", "words": 1}, {"at": "0x30000", "words": 1, "to": "data"}],
    external=[
        {
            "name": "x",
            "start": "0x80000000",
            "end": "0x80000008",
            "directory": "0x30008",
            "entries": 2,
            "stride": 4,
            "pcm16_rate": 48000,
        }
    ],
)


def test_a_data_table_word_becomes_a_relocation_against_the_lifted_data():
    doc = lf.lift(mf.parse(EXT_DOC), Fake(CODE, EXT_DATA))
    assert ("lift.data", 0, "sharc.data32", "lift.data", 68) in {
        (r["section"], r["offset"], r["type"], r["symbol"], r["addend"])
        for r in doc["relocs"]
    }


def test_an_external_in_a_file_leaves_offsets_in_its_directory_and_its_bytes_beside_the_object():
    m = mf.parse(EXT_DOC)
    doc = lf.lift(m, Fake(CODE, EXT_DATA))
    data = bytes.fromhex(doc["sections"][1]["hex"])
    assert data[8:16] == (0).to_bytes(4, "little") + (4).to_bytes(4, "little")
    assert [s["name"] for s in doc["sections"]] == ["lift.text", "lift.data"]
    assert {
        "name": "_x_dir",
        "section": "lift.data",
        "value": 8,
        "global": True,
    } in doc["symbols"]
    files = lf.external_files(m, Fake(CODE, EXT_DATA))
    assert files["x.bin"] == bytes(range(8))
    wav = files["x.wav"]
    assert wav[:4] == b"RIFF" and wav[8:12] == b"WAVE" and wav[-8:] == bytes(range(8))
    assert int.from_bytes(wav[24:28], "little") == 48000


def test_an_external_in_a_section_relocates_its_directory_against_it():
    ext = [dict(EXT_DOC["external"][0], place="section")]
    doc = lf.lift(mf.parse(dict(EXT_DOC, external=ext)), Fake(CODE, EXT_DATA))
    sec = doc["sections"][2]
    assert (sec["name"], bytes.fromhex(sec["hex"])) == ("lift.x", bytes(range(8)))
    relocs = {
        (r["section"], r["offset"], r["symbol"], r["addend"]) for r in doc["relocs"]
    }
    assert {("lift.data", 8, "lift.x", 0), ("lift.data", 12, "lift.x", 4)} <= relocs
    assert (
        lf.external_files(mf.parse(dict(EXT_DOC, external=ext)), Fake(CODE, EXT_DATA))
        == {}
    )


def test_a_directory_word_outside_its_external_is_an_error():
    bad = {
        **EXT_DATA,
        0x30000: EXT_DATA[0x30000][:12] + (0x80000008).to_bytes(4, "little"),
    }
    with pytest.raises(lf.LiftError, match="directory word"):
        lf.lift(mf.parse(EXT_DOC), Fake(CODE, bad))


@pytest.mark.parametrize(
    "change",
    [
        {"directory": "0x3000c", "entries": 2},  # the second pointer runs past range d
        {"start": "0x30000", "end": "0x30008"},  # inside lifted data
        {"place": "l1"},
    ],
)
def test_an_external_that_does_not_fit_is_refused(change):
    ext = [dict(EXT_DOC["external"][0], **change)]
    with pytest.raises(mf.ManifestError):
        mf.parse(dict(EXT_DOC, external=ext))


def test_the_reader_takes_l2_and_ddr_data_at_their_own_address():
    class Mem:
        def read(self, at: int, n: int) -> bytes:
            return at.to_bytes(4, "big")[:n]

    rd = source.Reader(Mem())  # type: ignore[arg-type]
    assert rd.dm(0x20077000, 4) == (0x20077000).to_bytes(4, "big")
    assert rd.dm(0x8045B0C8, 4) == (0x8045B0C8).to_bytes(4, "big")
    assert rd.dm(0x266D08, 4) != (0x266D08).to_bytes(4, "big")


@pytest.mark.parametrize("register", [0, 1])
def test_oscillator_pool_word_starts_empty_and_loads_the_correct_register(register):
    doc = {**DOC, "data": [DOC["data"][0], {**DOC["data"][1], "pool_base": True}]}
    insn = bytes([register, 0x0F]) + abs32(0x30044)[2:]
    code = {**CODE, 0x1000: CODE[0x1000][:6] + insn + CODE[0x1000][12:]}
    obj = lf.lift(mf.parse(doc), Fake(code, DATA))
    text, data = obj["sections"]
    assert bytes.fromhex(text["hex"])[6:8] == bytes([register, 0x10])
    assert bytes.fromhex(data["hex"])[68:] == bytes(4)
    assert any(
        r["offset"] == 3 and r["addend"] == 68 and r["symbol"] == "lift.data"
        for r in obj["relocs"]
    )


def test_oscillator_pool_word_rejects_any_other_instruction():
    doc = {**DOC, "data": [DOC["data"][0], {**DOC["data"][1], "pool_base": True}]}
    code = {**CODE, 0x1000: CODE[0x1000][:6] + abs32(0x30044) + CODE[0x1000][12:]}
    with pytest.raises(lf.LiftError, match="literal move"):
        lf.lift(mf.parse(doc), Fake(code, DATA))
