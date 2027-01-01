"""tools/dsplift/scan.py: the relocation sites and the closed-set checks, on synthetic decode rows (no sharcdb, no firmware)."""

from tools.dsplift import manifest as mf
from tools.dsplift import scan as sc

M = mf.parse(
    {
        "name": "t",
        "image": {"file": "x.syx", "sha256": "00" * 32},
        "text": [
            {"name": "a", "start": "0x1000", "end": "0x1100"},
            {"name": "b", "start": "0x2000", "end": "0x2100"},
        ],
        "data": [{"name": "d", "start": "0x250000", "end": "0x250100"}],
        "tables": [{"at": "0x250010", "words": 2}],
    }
)


def f24(v: int) -> bytes:
    return bytes([0x04, 0x18, v >> 16 & 0xFF, 0]) + (v & 0xFFFF).to_bytes(2, "little")


def f32(v: int) -> bytes:
    return (
        bytes([0x1C, 0x0F])
        + (v >> 16).to_bytes(2, "little")
        + (v & 0xFFFF).to_bytes(2, "little")
    )


ROWS = [
    (0x1000, 6, "25a_direct", "CALL", f24(0x2000)),
    (0x1003, 6, "17a", "I4 = 0x250020", f32(0x250020)),
    (0x1006, 6, "16a", "DM(I7, M7) = 0x1009", f32(0x1009)),
    (0x1009, 6, "8a_rel", "CALL", f24((0x2004 - 0x1009) & 0xFFFFFF)),
    (0x100C, 6, "12a_imm", "DO 0x1010 UNTIL LCE", f32(64)),
    (0x2000, 4, "9b_abs", "RETURN", bytes(4)),
]
LITERALS = [(0x1003, 0x250020), (0x1006, 0x1009), (0x100C, 64)]
EDGES = [
    (0x1000, 0x2000, "call"),
    (0x1009, 0x2004, "call"),
    (0x2000, None, "indirect"),
    (0x1006, 0x1009, "fallthrough"),
]
WORDS = [(0x250010, 0x2003), (0x250014, 0x1001), (0x250018, 0x3F800000)]


def run(rows=ROWS, literals=LITERALS, edges=EDGES, words=WORDS):
    return sc.scan(M, rows, literals, edges, words)


def test_a_closed_set_gives_its_sites():
    s = run()
    assert s.problems == []
    assert (s.abs24, s.abs32, s.rel24, s.indirect) == (
        [0x1000],
        [0x1003, 0x1006],
        [0x1009],
        [0x2000],
    )


def test_what_leaves_the_set_is_a_problem():
    rows = [
        *ROWS,
        (0x1010, 6, "25a_direct", "CALL", f24(0x5000)),
        (0x1013, 6, "12a_imm", "DO 0x2010 UNTIL LCE", f32(4)),
    ]
    s = run(
        rows=rows,
        literals=[*LITERALS, (0x1016, 0x260000)],  # DM outside the lift
        edges=[*EDGES, (0x1020, 0x1030, "jump"), (0x2040, 0x6000, "jump")],
        words=[*WORDS, (0x250020, 0x2010)],  # a pc outside the declared tables
    )
    text = "\n".join(s.problems)
    for needle in (
        "absolute target 0x5000",
        "loop end leaves",
        "0x260000",
        "0x6000 is outside",
        "a lifted pc outside the tables",
    ):
        assert needle in text, needle
    assert "0x1020" not in text  # a branch inside its own range needs nothing


def test_a_table_word_that_is_no_pc_and_a_literal_outside_the_field_are_problems():
    s = run(
        words=[(0x250010, 0x2003), (0x250014, 0x3F800000)],
        literals=[*LITERALS, (0x2000, 0x1001)],
    )
    assert any("0x250014" in p and "not a lifted pc" in p for p in s.problems)
    assert any("0x2000" in p and "not the 32-bit field" in p for p in s.problems)


def test_data_tables_and_external_directories_are_checked():
    m = mf.parse(
        {
            "name": "t",
            "image": {"file": "x.syx", "sha256": "00" * 32},
            "text": [{"name": "a", "start": "0x1000", "end": "0x1100"}],
            "data": [{"name": "d", "start": "0x250000", "end": "0x250100"}],
            "tables": [{"at": "0x250000", "words": 1, "to": "data"}],
            "external": [
                {
                    "name": "x",
                    "start": "0x80000000",
                    "end": "0x80000100",
                    "directory": "0x250008",
                    "entries": 2,
                    "stride": 8,
                }
            ],
        }
    )
    good = [(0x250000, 0x250040), (0x250008, 0x80000000), (0x250010, 0x800000FE)]
    assert sc.scan(m, [], [], [], good).problems == []
    bad = [(0x250000, 0x260000), (0x250008, 0x80000100), (0x250010, 0x1000)]
    probs = sc.scan(m, [], [], [], bad).problems
    assert (
        len(probs) == 3
        and "not a lifted data address" in probs[0]
        and "directory word" in probs[1]
    )


def test_decoded_target_without_graph_edge_must_still_be_in_the_lift():
    rows = [(0x1000, 6, "jump", "JUMP IF EQ delayed  target=0x1100", bytes(6))]
    assert any(
        "decoded branch leaves" in p for p in sc.scan(M, rows, [], [], []).problems
    )
