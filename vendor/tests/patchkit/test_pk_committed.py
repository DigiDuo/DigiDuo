"""`pk_committed`: the gallery and `[uses]` counts from committed rows (the output of `patchkit records --json`)."""

import json
from contextlib import nullcontext
from types import SimpleNamespace

import pytest

from tools.control import digi_client
from tools.device import dklog, dkupload, modules_reply
from tools.patchkit import pk_committed

PARAM = 0x80000000


@pytest.mark.parametrize("same_pack", [True, False])
def test_loaded_records_requires_the_candidate_pack(monkeypatch, tmp_path, same_pack):
    dkm = tmp_path / "tone.dkm"
    dkm.write_bytes(b"packed")
    digest = dkupload.file_hash(dkm.read_bytes()).hex()
    path = "modules/tone.dkm"
    packet = b"DKR0"
    emu = SimpleNamespace(
        status=lambda: {"mode": "paused"},
        peek32={0x1000: int.from_bytes(packet, "big")}.get,
    )
    verified = []

    def verify(path):
        verified.append(path)
        return digest if same_pack else "stale digest"

    uploader = SimpleNamespace(
        info=lambda: {"port": "dt2", "debug_on": True},
        modules=lambda: {"modules": [{"name": "a/tone", "index": 2}]},
        ls=lambda _prefix: [(path, 6, digest)],
        verify=verify,
    )
    monkeypatch.setattr(digi_client.Emu, "connect", lambda _socket: nullcontext(emu))
    monkeypatch.setattr(dkupload, "Uploader", lambda _transport: uploader)
    rows = 1 | (2 << 8)
    name_hash = modules_reply.service_hash("tone")
    log = [
        (1, 0, dklog.K["MODULE_LATCH"], 0, (2, 0, 2, 0, 0)),
        (2, 0, dklog.K["MODULE_COMMIT"], 0, (2, rows, 0x1000, 4, name_hash)),
    ]
    monkeypatch.setattr(dklog, "read_all", lambda _uploader: (1, 2, log))
    records = {**device([0] * 8, [])["records"], "problems": []}
    binary = tmp_path / "patchkit"

    def decode(cmd, *, input, **_options):
        assert same_pack
        assert cmd == [str(binary), "records", "--json", "-"]
        assert input == packet
        return SimpleNamespace(returncode=0, stdout=json.dumps(records))

    monkeypatch.setattr(pk_committed.subprocess, "run", decode)
    args = ("a/tone", "dt2", dkm, binary, tmp_path / "emulator.sock")
    if same_pack:
        committed = pk_committed.loaded_records(*args)
        assert committed["records"] == records
        assert committed["commit"] == {
            "index": 2,
            "machineRows": 1,
            "paramRows": 2,
            "pageRows": 0,
            "addr": 0x1000,
            "size": 4,
        }
        assert committed["latched"] == [2]
    else:
        with pytest.raises(RuntimeError, match="no file matching the current pack"):
            pk_committed.loaded_records(*args)
    assert verified == [path]


def device(knobs, pages):
    return {
        "commit": {"size": 224},
        "records": {
            "counts": {"machine_rows": 1, "param_rows": 2, "page_rows": len(pages)},
            "machines": [
                {
                    "type": 7,
                    "clone_of": 0,
                    "own_dsp": 1,
                    "level": 10,
                    "knobs": knobs,
                    "name": "Tone",
                    "short": "TN",
                }
            ],
            "params": [
                {
                    "slot": 1,
                    "template": 204,
                    "min": 0,
                    "max": 100,
                    "default": 5,
                    "name": "Cut off",
                    "short": "CUT",
                },
                {
                    "slot": 2,
                    "template": 204,
                    "min": 0,
                    "max": 9,
                    "default": 1,
                    "name": "Cut off",
                    "short": "CT2",
                },
            ],
            "pages": pages,
            "effects": [],
        },
    }


def test_knobs_follow_the_codes_and_a_page_device_reads_its_page():
    machine_row = device([0xCA, PARAM, PARAM | 1, 0, 0, 0, 0, 0], [])
    page_row = device(
        [0] * 8,
        [
            {
                "type": 7,
                "knobs": [0, PARAM, 0, 0, 0, 0, 0, 0],
                "name": "T",
                "title": "Tone",
            }
        ],
    )
    models = {
        "dt2": {"slot_base": 0, "count": 8, "to": "machine"},
        "dn2": {"slot_base": 25, "count": 8, "to": "page"},
    }
    g = pk_committed.gallery(
        "a/tone", ["tone"], {"dt2": machine_row, "dn2": page_row}, models
    )
    assert [p["id"] for p in g["params"]["dt2"]] == [
        "cut_off_1",
        "cut_off_2",
    ]  # equal names get the slot
    dt2 = g["machines"][0]["devices"]["dt2"]
    assert dt2["knobs"][:3] == [
        {"slot": 0, "stock": 0xCA},
        {"slot": 1, "param": "cut_off_1"},
        {"slot": 2, "param": "cut_off_2"},
    ]
    assert len(dt2["knobs"]) == 8 and dt2["page"] is None
    dn2 = g["machines"][0]["devices"]["dn2"]
    assert dn2["knobs"] == [
        None,
        {"slot": 26, "param": "cut_off_1"},
    ]  # trailing empty knobs dropped
    assert dn2["page"] == {"name": "T", "title": "Tone"}


def test_uses_is_one_table_per_device():
    a, b = device([0] * 8, []), device([0] * 8, [])
    b["records"]["counts"] = {"machine_rows": 1, "param_rows": 9, "page_rows": 2}
    assert pk_committed.uses({"dt2": a, "dn2": b}) == {
        "dt2": {
            "machine_rows": a["records"]["counts"]["machine_rows"],
            "param_rows": a["records"]["counts"]["param_rows"],
            "page_rows": a["records"]["counts"]["page_rows"],
            "record_bytes": 224,
        },
        "dn2": {
            "machine_rows": 1,
            "param_rows": 9,
            "page_rows": 2,
            "record_bytes": 224,
        },
    }
